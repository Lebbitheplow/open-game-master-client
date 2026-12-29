// The shell UI's entry point: mounts the frame, wires the bridge's events
// to the screens, and paints the home. The screens themselves live in the
// sibling modules; all privileged work happens across window.odm.
import {
  applyDeckLayout,
  closeOverlay,
  closeUpdatePopup,
  isUpdatePopupOpen,
  mountShell,
  repaintUpdatePopup,
  showUpdatePopup,
  updateNoteFor,
} from "./chrome.js";
import { el } from "./dom.js";
import { closeDrawer, createDrawer, isDrawerOpen, toggleDrawer } from "./drawer.js";
import { bootDisplay, bootTheme } from "../shared/theme-boot.js";
import { setStillSheets } from "@/lib/motion-still";
import { startGamepad } from "./gamepad.js";
import { showShellToast } from "./toast.js";
import { renderHome } from "./home.js";
import { aiProgress, renderLocalAi } from "./local-ai.js";
import { openOffer } from "./offer-open.js";
import { connectServer, renderAdd, renderAuth } from "./servers.js";
import { escapeInGame, gameBack, isGameShowing, mountedHostId, preloadGame, tryOpenNative } from "./game-screen.js";
import { checkPendingShare, closeShareSheet, isShareSheetOpen, resumeShareIfWaiting, showShare } from "./share-in.js";
import { renderMovedWorld } from "./local.js";
import { moveWorldBusy, movedChanged, worldMoveChanged, worldMovePhase } from "./move-world.js";
import { renderSettings, worldTransferPhase } from "./settings.js";
import { refresh, refreshFeed, state, tunnelWatchers } from "./state.js";
import { closeSteamOffer, isSteamOfferOpen, maybeOfferSteam } from "./steam.js";
import { endTour, isTourActive, maybeStartAppTour } from "./tour.js";
import { formatShellText, localizeShellComputed, shellText, syncShellLanguage } from "./shell-language.js";

const { drawer, scrim } = createDrawer();
mountShell(drawer, scrim);
// The game locale store also drives changes made from in-game Settings.
new MutationObserver(() => syncShellLanguage()).observe(document.documentElement, { attributeFilter: ["lang"] });

function goHome(): void {
  void refresh().then(() => renderHome());
}

function rerenderHome(): void {
  if (state.screenName === "home") renderHome();
}

// The way back, for Android's back gesture and a controller's B: a running
// tour ends first, then the update popup, the Add to Steam offer, an open
// drawer and a shell screen over a world close; then, for the gesture,
// whatever the world's page has open (escapeGame: the pad sends its own
// Escape before it asks); then the world's previous page, and any inner
// screen returns home. layersOnly stops after the closing part. At home,
// atRoot decides what back means.
function goBack(layersOnly: boolean, atRoot: () => void, escapeGame = false): void {
  if (isTourActive()) endTour();
  else if (closeShareSheet()) return;
  else if (isUpdatePopupOpen()) closeUpdatePopup();
  else if (isSteamOfferOpen()) closeSteamOffer();
  else if (isDrawerOpen()) closeDrawer();
  else if (closeOverlay() || (escapeGame && isGameShowing() && escapeInGame()) || layersOnly) return;
  else if (isGameShowing() && gameBack()) return;
  else if (state.screenName === "home") atRoot();
  else goHome();
}

// Screens that show live status (the device world, the tunnel) repaint in
// place when it changes; the others keep what they have.
function rerenderLive(): void {
  if (state.screenName === "home") renderHome();
  else if (state.screenName === "settings") renderSettings();
}

// Somebody at this device is not at the other one, which spares the app
// looking for its asks (src/shared/remembered-devices.ts).
let usedAt = 0;
for (const kind of ["pointerdown", "keydown", "wheel"]) {
  window.addEventListener(
    kind,
    () => {
      if (Date.now() - usedAt < 5_000) return;
      usedAt = Date.now();
      window.odm.deviceUsed?.();
    },
    { capture: true, passive: true },
  );
}

// Whether the screen shown was painted with a move on.
let movePainted = false;

window.odm.onEvent((event) => {
  if (event.kind === "show-manager") {
    if (event.notice) showShellToast(event.notice);
    goHome();
    void refreshFeed();
  } else if (event.kind === "back") {
    // Android's back gesture: a world's open tour or dialog closes before
    // its page goes back, and home leaves the app, the way a root screen
    // should.
    goBack(false, () => void window.odm.leaveApp?.(), true);
  } else if (event.kind === "local-status") {
    state.local = event.status;
    rerenderLive();
    movedChanged();
  } else if (event.kind === "tunnel-status") {
    state.tunnel = event.status;
    for (const watcher of tunnelWatchers) watcher();
    rerenderLive();
  } else if (event.kind === "world-transfer") {
    worldTransferPhase(event.phase);
    worldMovePhase(event.phase);
  } else if (event.kind === "world-move") {
    worldMoveChanged(event.status);
    // Another device asked for the world: whatever this one shows of it is
    // about to be the copy left behind. A table on somebody else's server
    // is not.
    if (event.status.to && event.status.state === "preparing" && state.screenName !== "local-moved" && (!isGameShowing() || mountedHostId() === "local")) {
      renderMovedWorld("");
    }
    // The share row on the open screen follows whether a move is on.
    if (movePainted !== moveWorldBusy()) {
      movePainted = moveWorldBusy();
      rerenderLive();
    }
  } else if (event.kind === "home-feed") {
    state.feed = event.feed;
    rerenderHome();
    // Back from a sign-in the share sheet asked for: the sheet again.
    if (!event.partial) resumeShareIfWaiting();
  } else if (event.kind === "shared-recordings") {
    // A recording shared to the app: which campaign is it for?
    showShare(event.batch);
  } else if (event.kind === "local-ai-progress") {
    const installing =
      state.screenName === "local-ai-install" || state.screenName === "local-ai-comfy-install";
    const bar = aiProgress.current;
    if (installing && bar && event.status.progress) {
      bar.fill.style.width = `${event.status.progress.percent}%`;
      const { label, percent } = event.status.progress;
      localizeShellComputed(bar.label, () => `${shellText(label)} (${percent}%)`);
    } else if (state.screenName === "local-ai") {
      // The installed-on-this-machine card follows the engine live: a
      // crash, a restart, a start that gave up.
      renderLocalAi(true, event.status);
    }
  } else if (event.kind === "update-progress") {
    const progress = event.progress;
    if (progress.state === "available") {
      // The background check found something: keep its status so the
      // footer and Settings offer the update button straight away.
      if (progress.status) state.updateStatus = progress.status;
      state.updateNote = () => updateNoteFor(progress.status, progress.latest);
      // A popup, not a line of small print: an app behind its host is a
      // source of trouble the player should hear about at once.
      if (progress.status) showUpdatePopup(progress.status);
    } else if (progress.state === "downloading") {
      state.updateNote = () => formatShellText("Downloading update... {percent}%", { percent: progress.percent });
    } else if (progress.state === "installing") {
      state.updateNote = () => shellText(progress.message || "Installing the update...");
    } else if (progress.state === "ready") {
      state.updateNote = () => shellText(progress.message || "Restarting to install the update...");
    } else if (progress.state === "error") {
      state.updateNote = progress.error;
    }
    repaintUpdatePopup();
    rerenderLive();
  } else if (event.kind === "open-offer") {
    // An offer's notification was tapped: its table, at its card, over
    // whatever shell screen was laid on top.
    closeOverlay();
    void openOffer(event);
  } else if (event.kind === "open-server") {
    closeOverlay();
    void refresh().then(() => {
      const server = state.servers.find((entry) => entry.id === event.serverId);
      if (!server) return;
      state.joinIntent = event.code ? { origin: server.origin, code: event.code, knownServerId: server.id } : null;
      void connectServer(server, el("button"));
    });
  } else if (event.kind === "join-request") {
    // A second pass at the same server (the address alone, once the code
    // has already brought us here) must not wipe the code: it is the whole
    // invitation, and losing it is what made a joiner meet "this server
    // needs an invite code" straight after typing one.
    const carried =
      !event.code && state.joinIntent?.origin === event.origin ? state.joinIntent.code : event.code;
    state.joinIntent = {
      origin: event.origin,
      code: carried,
      knownServerId: event.knownServerId,
    };
    void refresh().then(() => {
      if (event.knownServerId) {
        const known = state.servers.find((server) => server.id === event.knownServerId);
        if (known) {
          void window.odm.probeServer(known.origin).then((probed) => {
            if (probed.ok) renderAuth(probed.probe, "login", known.username);
            else renderHome();
          });
          return;
        }
      }
      // The address is known either way, so nobody is sent back to the
      // form to type it again. A world an app is hosting opens on joining,
      // since there is no account to sign in to yet and no password to
      // have; a server someone runs opens on sign-in, where a returning
      // player belongs, with Create account one tap away.
      void window.odm.probeServer(event.origin).then((probed) => {
        if (!probed.ok) {
          renderAdd(event.origin);
          return;
        }
        renderAuth(probed.probe, probed.probe.deviceWorld ? "register" : "login", "");
      });
    });
  }
});

void window.odm.appInfo().then((info) => {
  state.appInfo = info;
  applyDeckLayout();
  // The background check may have answered before this page was listening.
  if (info.update?.available) {
    state.updateStatus = info.update;
    state.updateNote = () => updateNoteFor(info.update ?? null);
    showUpdatePopup(info.update);
  }
  rerenderHome();
});

// The remembered feed paints at once; the fresh one lands as a home-feed
// event once every host has answered.
void window.odm
  .homeFeedCached()
  .then((feed) => {
    state.feed = feed;
    rerenderHome();
  })
  .catch(() => undefined);
// A controller (the Steam Deck's, or any pad) drives the shell and the
// game screens; B backs out but never leaves the app from home. Steam's
// keyboard is asked for only where Steam runs the session.
startGamepad({
  back: (layersOnly) => goBack(layersOnly, () => undefined),
  menu: () => toggleDrawer(),
  settings: () => {
    if (state.overlayName === "settings") closeOverlay();
    else if (state.screenName === "settings") goHome();
    else renderSettings();
  },
  keyboard: (field) => {
    if (!state.appInfo?.deck?.steam || !window.odm.steamKeyboard) return;
    if (!field) {
      void window.odm.steamKeyboard(false);
      return;
    }
    const box = field.getBoundingClientRect();
    const multiline = field instanceof HTMLTextAreaElement || field.isContentEditable;
    void window.odm.steamKeyboard(true, { x: box.left, y: box.top, width: box.width, height: box.height }, multiline);
  },
  // Steam's input module did this in Game Mode until the app stopped loading
  // it (dropSteamInputModule in src/shared/deck.ts).
  clickOpensKeyboard: () => state.appInfo?.deck?.gameMode === true,
  notice: showShellToast,
});

// Escape closes a shell screen laid over a world (the drawer's own
// listener closes the drawer the same way). On a shell screen of its own
// (Settings, Story AI, adding a server) it is the way back, as Android's
// back and a controller's B are: home. Read in the capture phase, before
// the tour, the drawer and the Steam offer close themselves, so their
// Escape stays theirs. A world's page keeps Escape for its own dialogs, the
// home screen has nowhere further back, and in a text field the first
// Escape only leaves the field, so nothing typed is lost to it. An open menu
// (the topbar's language menu) closes itself on Escape first, so the screen
// under it stays.
document.addEventListener(
  "keydown",
  (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest("[role='menu']")) return;
    if (closeOverlay() || closeShareSheet()) {
      event.preventDefault();
      return;
    }
    if (isShareSheetOpen() || isTourActive() || isUpdatePopupOpen() || isSteamOfferOpen() || isDrawerOpen()) return;
    if (isGameShowing() || state.screenName === "home") return;
    const field = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("input, textarea, select, [contenteditable]") : null;
    if (field) {
      field.blur();
      return;
    }
    event.preventDefault();
    goHome();
  },
  true,
);

// The screens' theme reaches the shell's own chrome through the same
// attribute the server sets on <html> (docs/vtt-parity-implementation-plan.md
// 18.2, phase 29); the OS frame follows through the bridge.
new MutationObserver(() => {
  const mode = document.documentElement.dataset.theme === "light" ? "light" : "dark";
  void window.odm.setTheme?.(mode);
}).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

// The saved visual theme and brightness, laid now so the home, the drawer
// and Settings open in them; the game screens' applyTheme (theme-mode.ts)
// lays the same two, plus the theme's artwork, once their bundle runs.
// With brightness on Auto the server follows the system from its root
// layout, which the apps never mount, so the shell follows it here.
function readPreference(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
const lightScheme = window.matchMedia("(prefers-color-scheme: light)");
function layBrightness(theme: "dark" | "light"): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
}
const boot = bootTheme(readPreference("odm.appearance"), readPreference("odm.theme"), lightScheme.matches, readPreference("odm.appearance-look"));
if (!document.documentElement.dataset.appearance) document.documentElement.dataset.appearance = boot.appearance;
layBrightness(boot.theme);
// Text size, Reading font and Motion, laid now for the same reason. Still
// opens the shell's own reduced-motion rules as well as the game's: the
// server's motion-still.ts, shared with the game bundle through the window.
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const display = bootDisplay(readPreference("odm.ui-scale"), readPreference("odm.lettering"), readPreference("odm:effects"), reduceMotion.matches);
document.documentElement.style.fontSize = display.fontSize;
document.documentElement.style.setProperty("--ui-scale", String(display.scale));
if (display.lettering === "plain") document.documentElement.dataset.lettering = "plain";
// data-reduced-motion, as the game screens' effects-mode.ts lays it (never
// data-motion, which marks an element the press answers).
if (display.still) document.documentElement.dataset.reducedMotion = "reduce";
setStillSheets(display.still && !reduceMotion.matches);
lightScheme.addEventListener("change", () => {
  const saved = readPreference("odm.theme");
  if (saved !== "dark" && saved !== "light") layBrightness(lightScheme.matches ? "light" : "dark");
});

// A second window opened for the table view (phase 28) boots straight into
// the campaign's table route instead of the home screen.
const tableQuery = new URLSearchParams(window.location.search);
const tableHost = tableQuery.get("table") === "1" ? tableQuery.get("host") ?? "" : "";
const tableCampaign = tableQuery.get("campaign") ?? "";

void refresh().then(async () => {
  if (tableHost && tableCampaign) {
    const tablePath = `/campaigns/${encodeURIComponent(tableCampaign)}/table`;
    let opened = false;
    if (tableHost !== "local" && window.odm.prepareRemote) {
      const prepared = await window.odm.prepareRemote(tableHost).catch(() => null);
      if (prepared?.ok) {
        opened = await tryOpenNative(tableHost, tablePath, prepared.version, prepared.session).catch(() => false);
      }
    } else {
      // The device world and Android keep their existing native entry path.
      const server = state.servers.find((entry) => entry.id === tableHost);
      const probed = server ? await window.odm.probeServer(server.origin).catch(() => null) : null;
      const version = probed?.ok ? probed.probe.version : state.local.serverVersion;
      opened = await tryOpenNative(tableHost, tablePath, version).catch(() => false);
    }
    if (opened) return;
  }
  renderHome();
  void refreshFeed();
  // A recording shared to the app before this page listened (the share
  // that started it, or one still waiting from a run Android ended).
  void checkPendingShare();
  maybeStartAppTour();
  maybeOfferSteam();
  // Once the home screen is up, the game bundle loads in the background so
  // entering a world does not start with a blank page.
  setTimeout(preloadGame, 1000);
});
