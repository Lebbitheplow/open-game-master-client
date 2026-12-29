import { ASK_WAIT_MS, askPlace, askedCode, isMetDevice, newAskNonce, writeAsk, type MetDevice, type RememberedDevice } from "./remembered-devices";
import { runWorldJob, type WorldCounts, type WorldRequest } from "./world-transfer";

// Moving the device world straight to the player's other device with a code
// (the server's src/lib/ops/world-move.ts). The two worlds' servers do the
// talking; the apps open the way between them and carry the code. Pure over
// injected I/O, so the desktop's main process and the phone's bridge share
// it and the tests drive it.
//
// The way is the Wi-Fi, a tunnel, or both: the old device opens what it can,
// and its address goes into the broker's table registry under a name only
// the code leads to. The QR carries the addresses too, so two devices on one
// network need no internet.
//
// Friends: the campaigns' room codes are taken offline for the length of the
// move (nobody should walk into a world that is leaving), and the secrets
// that claim them go across with it. Their apps then find the world at its
// new device the way they find any world that came back at a new address
// (relocate.ts), already signed in.

export interface FoundWorld {
  name: string;
  nearby: boolean;
  bytes: number;
  serverVersion: string;
  createdAt: string;
  owner: string;
  // When somebody last played in it, "" when nobody has yet.
  lastPlayed: string;
  counts: WorldCounts;
  // This device's own campaigns, which it replaces: how many there are, how
  // many exist nowhere else, and those it has too but without what was last
  // played here, newest first.
  replaces: { campaigns: number; onlyHere: number; ahead: { title: string; lastPlayed: string }[] };
}

// Whether bringing the world here would lose anything. When it would not,
// this device only has an older copy of the same world.
export function losesPlay(found: Pick<FoundWorld, "replaces">): boolean {
  return found.replaces.onlyHere > 0 || found.replaces.ahead.length > 0;
}

const TITLES_SHOWN = 3;

// The campaigns with play here that the coming world lacks, as one line
// names them: a few titles, and how many more there are.
export function aheadTitles(ahead: FoundWorld["replaces"]["ahead"], locale?: string): string {
  const titles = ahead.slice(0, TITLES_SHOWN).map(({ title }) => title);
  if (ahead.length > TITLES_SHOWN) titles.push(`+${ahead.length - TITLES_SHOWN}`);
  return new Intl.ListFormat(locale, { type: "unit" }).format(titles);
}

export interface WorldMoveStatus {
  state: "idle" | "preparing" | "ready" | "sending" | "unsure" | "moved" | "expired" | "error";
  // What is being done while preparing.
  phase: string;
  code: string;
  // What the QR says: the code, and where this device is.
  link: string;
  // From where the code works now. The Wi-Fi does not wait for the tunnel,
  // which can take a minute: "opening" is the one while the other comes up.
  reach: "anywhere" | "wifi" | "opening";
  percent: number;
  error: string;
  // The remembered device that asked for the world; "" when it goes to
  // whoever has the code.
  to: string;
}

export const MOVE_IDLE: WorldMoveStatus = {
  state: "idle",
  phase: "",
  code: "",
  link: "",
  reach: "opening",
  percent: 0,
  error: "",
  to: "",
};

// While a move is on, the world is neither played nor shared.
export function moveUnderWay(status: WorldMoveStatus): boolean {
  return ["preparing", "ready", "sending", "unsure"].includes(status.state);
}

const CODE = /^[A-HJ-KM-NP-Z2-9]{12}$/;

export function groupMoveCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, "$1-");
}

export function moveLink(code: string, origins: readonly string[]): string {
  const query = new URLSearchParams({ c: code });
  for (const origin of origins) query.append("a", origin);
  return `odm://move?${query}`;
}

// A code as typed, or the QR's link. The world's server judges the
// addresses; here they only have to look like some.
export function parseMoveInput(raw: unknown): { code: string; origins: string[] } | null {
  if (typeof raw !== "string" || raw.length > 1000) return null;
  const typed = raw.toUpperCase().replace(/[\s-]/g, "");
  if (CODE.test(typed)) return { code: typed, origins: [] };
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "odm:" || (url.host || url.pathname.replace(/^\/+/, "")) !== "move") return null;
  const code = (url.searchParams.get("c") ?? "").toUpperCase();
  if (!CODE.test(code)) return null;
  return { code, origins: url.searchParams.getAll("a").filter((origin) => /^https?:\/\/\S+$/.test(origin)).slice(0, 4) };
}

export interface WorldMoveDeps {
  // The world awake, and its admin route with the owner's session.
  session(): Promise<{ origin: string; request: WorldRequest }>;
  lan: {
    // Whether the player already shares on the Wi-Fi.
    shared(): Promise<boolean>;
    // Restarts the world when it changes.
    share(on: boolean): Promise<void>;
    // "" when it is not shared, or there is no network.
    origin(): Promise<string>;
  };
  tunnel: {
    running(): boolean;
    // The public address, or a throw.
    start(): Promise<string>;
    stop(): Promise<void>;
  };
  codes: {
    // True takes the room codes offline and keeps them so; false lets them
    // follow the tunnel again.
    hold(on: boolean): Promise<void>;
    owned(origin: string): Promise<string[]>;
    secretFor(code: string): Promise<string>;
    keep(secrets: Record<string, string>): Promise<void>;
    // The codes belong to another device now: this one must not take them
    // offline there while tidying up after itself.
    letGo(): Promise<void>;
  };
  registry: {
    put(lookup: string, secret: string, url: string): Promise<boolean>;
    drop(lookup: string, secret: string): Promise<void>;
    resolve(lookup: string): Promise<string>;
  };
  // When this device's world left it, "" when it is at home here, and the
  // id of the device it went to where that is known.
  setMovedAt(iso: string, to?: string): Promise<void>;
  devices: {
    self(): Promise<{ id: string; name: string }>;
    // One the player trusts, or null.
    trusted(id: string): Promise<RememberedDevice | null>;
    // Kept to ask the player about, or under its new key when trusted.
    meet(device: MetDevice): Promise<void>;
  };
  // Swaps a fetched world in, restarts, signs its owner in.
  adopt(commit: (request: WorldRequest, ownerPassword: string) => Promise<{ owner: string }>): Promise<string>;
  randomSecret(): string;
  emit(status: WorldMoveStatus): void;
  onPhase(phase: string): void;
  wait?(ms: number): Promise<void>;
  now?(): number;
}

type Outcome<T> = ({ ok: true } & T) | { ok: false; error: string };

interface ServerMove {
  state: "packing" | "ready" | "sending" | "sent" | "moved" | "expired" | "unsure" | "failed";
  phase: string;
  code: string;
  lookup: string;
  bytes: number;
  sentBytes: number;
  // Moves on whenever the other device is heard from.
  expiresAt?: string;
  error: string;
  device?: { id: string; name: string } | null;
}

const POLL_MS = 1000;
// The world restarts around a move, and a phone's radio blinks.
const SILENCES_ALLOWED = 20;
const TOO_OLD = "This world's server is too old to move worlds. Update the app, then try again.";
// How long a device that asked may take to come for the world.
const ASKED_WAIT_MS = 3 * 60_000;
// How often the asking one looks for the answer: the broker counts requests
// per minute, and both devices may share one address.
const ANSWER_POLL_MS = 5_000;
const TAKE_GIVE_UP_MS = 12 * 60 * 60_000;

class Refusal extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function createWorldMove(deps: WorldMoveDeps) {
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let status: WorldMoveStatus = MOVE_IDLE;
  let receiving = false;
  // The move under way, so a call that comes back after a cancel finds
  // itself out of date.
  let run = 0;
  let opened: { lan: boolean; tunnel: boolean; held: boolean; lookup: string; secret: string } | null = null;
  let found: { name: string } | null = null;
  // Bumped to end an ask that is waiting for its answer.
  let asking = 0;
  const now = (): number => deps.now?.() ?? Date.now();
  // The start under way, which a cancel lets unwind before it answers.
  let starting: Promise<unknown> | null = null;

  const set = (next: Partial<WorldMoveStatus>): void => {
    status = { ...status, ...next };
    deps.emit(status);
  };
  const said = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);

  async function call<T>(request: WorldRequest, body: object): Promise<T> {
    const reply = await request("POST", body);
    if (reply.status >= 200 && reply.status < 300) return reply.data as T;
    const error = (reply.data as { error?: unknown } | null)?.error;
    // A server from before moves answers its "Unknown action.".
    if (reply.status === 404 && !error) throw new Error(TOO_OLD);
    if (error === "Unknown action.") throw new Error(TOO_OLD);
    throw new Refusal(typeof error === "string" && error ? error : "The world could not be moved.", reply.status);
  }

  // Closes what the move opened. A world that left is not shared from here
  // any more, whoever had switched that on.
  async function close(left: boolean): Promise<void> {
    const ways = opened;
    opened = null;
    if (!ways) return;
    if (ways.lookup) await deps.registry.drop(ways.lookup, ways.secret).catch(() => undefined);
    if (left) await deps.codes.letGo().catch(() => undefined);
    // One this move opened is stopped even while it is still opening: it
    // would come up later as a share nobody asked for.
    if (ways.tunnel || (left && deps.tunnel.running())) await deps.tunnel.stop().catch(() => undefined);
    if (ways.held) await deps.codes.hold(false).catch(() => undefined);
    if (ways.lan || (left && (await deps.lan.shared().catch(() => false)))) await deps.lan.share(false).catch(() => undefined);
  }

  async function serverMove(request: WorldRequest): Promise<ServerMove | null> {
    const reply = await request("GET");
    if (reply.status >= 400) throw new Error("The world did not answer.");
    return (reply.data as { move?: ServerMove | null } | null)?.move ?? null;
  }

  // Watches the old device's server until the move is decided.
  async function follow(mine: number, request: WorldRequest, key: string): Promise<void> {
    let silences = 0;
    const since = now();
    let unheard: string | undefined;
    while (mine === run) {
      await wait(POLL_MS);
      if (mine !== run) return;
      let move: ServerMove | null;
      try {
        move = await serverMove(request);
        silences = 0;
      } catch {
        if ((silences += 1) <= SILENCES_ALLOWED) continue;
        await close(false);
        if (mine === run) set({ ...MOVE_IDLE, state: "error", error: "Your world stopped while it was being moved. It is still here." });
        return;
      }
      if (mine !== run) return;
      if (!move || move.state === "failed") {
        await close(false);
        if (mine === run) set({ ...MOVE_IDLE, state: "error", error: move?.error || "The world could not be moved." });
        return;
      }
      if (move.state === "expired") {
        await close(false);
        if (mine === run) set({ ...MOVE_IDLE, state: "expired" });
        return;
      }
      if (move.state === "moved") {
        await left(mine, move.device ? { ...move.device, key } : null);
        return;
      }
      // A device that asked comes within moments or not at all, so its world
      // is not held for as long as a code somebody has yet to type.
      unheard ??= move.expiresAt;
      if (status.to && move.state === "ready" && move.expiresAt === unheard && now() - since > ASKED_WAIT_MS) {
        run += 1;
        await request("POST", { action: "move-withdraw" }).catch(() => undefined);
        await close(false);
        set({ ...MOVE_IDLE, state: "expired" });
        return;
      }
      if (move.state === "unsure") {
        if (status.state !== "unsure") set({ state: "unsure", code: "", link: "" });
        return;
      }
      const state = move.state === "ready" ? "ready" : "sending";
      const percent = move.bytes ? Math.floor((move.sentBytes / move.bytes) * 100) : 0;
      if (state !== status.state || percent !== status.percent) set({ state, percent });
    }
  }

  async function left(mine: number, taker: MetDevice | null): Promise<void> {
    if (isMetDevice(taker)) await deps.devices.meet(taker).catch(() => undefined);
    await deps.setMovedAt(new Date(now()).toISOString(), taker?.id ?? "");
    await close(true);
    if (mine === run) set({ ...MOVE_IDLE, state: "moved" });
  }

  // The old device: opens the ways in, has the world packed, and answers
  // with a code to type or scan on the other one. For a remembered device
  // that asked, the code is one it already knows.
  function start(asked?: { device: RememberedDevice; nonce: string }): Promise<Outcome<{ status: WorldMoveStatus }>> {
    const attempt = open(asked);
    starting = attempt;
    return attempt.finally(() => {
      if (starting === attempt) starting = null;
    });
  }

  async function open(asked?: { device: RememberedDevice; nonce: string }): Promise<Outcome<{ status: WorldMoveStatus }>> {
    if (receiving) return { ok: false, error: "This device is taking a world in. Cancel that first." };
    if (moveUnderWay(status)) return { ok: true, status };
    const mine = (run += 1);
    const cancelled = (): void => {
      if (mine !== run) throw new Error("cancelled");
    };
    const to = asked?.device.name ?? "";
    set({ ...MOVE_IDLE, state: "preparing", phase: "Getting your world ready", to });
    const ways = { lan: false, tunnel: false, held: false, lookup: "", secret: "" };
    opened = ways;
    let request: WorldRequest | null = null;
    try {
      // The Wi-Fi first: switching it on restarts the world, which would
      // end a move already offered.
      if (!(await deps.lan.shared())) {
        ways.lan = true;
        await deps.lan.share(true).catch(() => undefined);
      }
      cancelled();
      const lan = await deps.lan.origin().catch(() => "");
      const session = await deps.session();
      cancelled();
      request = session.request;
      const codes = await deps.codes.owned(session.origin);
      const tableSecrets: Record<string, string> = {};
      for (const code of codes) tableSecrets[code] = await deps.codes.secretFor(code);
      ways.held = true;
      await deps.codes.hold(true);
      cancelled();
      const key = asked?.device.key ?? deps.randomSecret();
      await call(request, {
        action: "move-offer",
        tableSecrets,
        lanOrigins: lan ? [lan] : [],
        device: { ...(await deps.devices.self()), key },
        ...(asked ? { code: await askedCode(asked.device.key, asked.nonce) } : {}),
      });
      ways.tunnel = !deps.tunnel.running();
      const tunnel = deps.tunnel.start().catch(() => "");
      let move: ServerMove | null;
      for (;;) {
        cancelled();
        move = await serverMove(request);
        if (!move) throw new Error("The world could not be packed.");
        if (move.state === "failed") throw new Error(move.error || "The world could not be packed.");
        if (move.state !== "packing") break;
        if (move.phase && move.phase !== status.phase) set({ phase: move.phase });
        await wait(300);
      }
      cancelled();
      const { lookup } = move;
      // Not shown when a device asked: it is no code for anybody to type.
      const code = asked ? "" : move.code;
      const link = (origins: string[]): string => (asked ? "" : moveLink(code, origins));
      ways.lookup = lookup;
      ways.secret = deps.randomSecret();
      const list = (url: string): Promise<boolean> => deps.registry.put(lookup, ways.secret, url).catch(() => false);
      if (lan) {
        // Without the registry a typed code leads nowhere, but a scanned
        // one brings the address along.
        const listed = await list(lan);
        cancelled();
        set({ state: "ready", phase: "", code: listed ? code : "", link: link([lan]), reach: "opening" });
        void tunnel.then(async (online) => {
          if (mine !== run || opened !== ways) return;
          if (!online) return set({ reach: "wifi" });
          const known = await list(online);
          if (mine !== run || opened !== ways) return deps.registry.drop(lookup, ways.secret).catch(() => undefined);
          set({ code: known || listed ? code : "", link: link([lan, online]), reach: "anywhere" });
        });
      } else {
        set({ phase: "Opening the way to your other device" });
        const online = await tunnel;
        cancelled();
        if (!online) throw new Error("This device is not on a network right now.");
        const listed = await list(online);
        cancelled();
        if (!listed) throw new Error("Could not reach the internet to hand out a code. Try again.");
        set({ state: "ready", phase: "", code, link: link([online]), reach: "anywhere" });
      }
      void follow(mine, request, key);
      return { ok: true, status };
    } catch (err) {
      if (request) await request("POST", { action: "move-withdraw" }).catch(() => undefined);
      await close(false);
      if (mine !== run) return { ok: true, status };
      set({ ...MOVE_IDLE, state: "error", error: said(err, "The world could not be moved.") });
      return { ok: false, error: status.error };
    }
  }

  // Called off, or "it did not arrive": the world plays on here.
  async function cancel(): Promise<void> {
    run += 1;
    if (starting) {
      // A tunnel can take a minute to open; stopping it ends the wait.
      if (opened?.tunnel) await deps.tunnel.stop().catch(() => undefined);
      await starting;
    } else if (moveUnderWay(status)) {
      const session = await deps.session().catch(() => null);
      await session?.request("POST", { action: "move-withdraw" }).catch(() => undefined);
      await close(false);
    }
    set(MOVE_IDLE);
  }

  // "It did arrive", of a world whose new device went quiet at the end.
  async function arrived(): Promise<Outcome<object>> {
    if (status.state !== "unsure") return { ok: false, error: "The world has not been sent." };
    const mine = (run += 1);
    try {
      const { request } = await deps.session();
      await call(request, { action: "move-arrived" });
      await left(mine, null);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: said(err, "Something went wrong.") };
    }
  }

  // Plays on with the copy a move left behind.
  async function keepCopy(): Promise<void> {
    await deps.setMovedAt("");
    const session = await deps.session().catch(() => null);
    await session?.request("POST", { action: "move-withdraw" }).catch(() => undefined);
    if (status.state === "moved") set(MOVE_IDLE);
  }

  // The new device: finds the world behind a code and says what it holds.
  async function find(raw: unknown): Promise<Outcome<{ found: FoundWorld }>> {
    if (moveUnderWay(status)) return { ok: false, error: "This device is sending its own world. Cancel that first." };
    const input = parseMoveInput(raw);
    if (!input) return { ok: false, error: "That is not a move code. It is 12 letters and numbers." };
    receiving = true;
    try {
      const { request } = await deps.session();
      const { lookup } = await call<{ lookup: string }>(request, { action: "move-lookup", code: input.code });
      const listed = await deps.registry.resolve(lookup).catch(() => "");
      const origins = [...new Set([...input.origins, listed].filter(Boolean))];
      if (origins.length === 0) {
        throw new Error("No device is sending a world with that code. Check the code, and that both devices are online.");
      }
      const answer = await call<{ found: FoundWorld }>(request, { action: "move-find", code: input.code, origins });
      found = { name: answer.found.name };
      return { ok: true, found: answer.found };
    } catch (err) {
      receiving = false;
      return { ok: false, error: said(err, "The world could not be found.") };
    }
  }

  // The new device, for one that remembers it: asks for the world, waits
  // for the other app to see that, and finds the world it then offers.
  async function bring(id: string): Promise<Outcome<{ found: FoundWorld | null }>> {
    if (moveUnderWay(status)) return { ok: false, error: "This device is sending its own world. Cancel that first." };
    if (receiving) return { ok: false, error: "This device is taking a world in. Cancel that first." };
    receiving = true;
    const mine = (asking += 1);
    let place: { lookup: string; secret: string } | null = null;
    try {
      const device = await deps.devices.trusted(id);
      if (!device) throw new Error("This device is not remembered any more. Use a code instead.");
      const self = await deps.devices.self();
      const nonce = newAskNonce();
      const code = await askedCode(device.key, nonce);
      const { request } = await deps.session();
      const { lookup } = await call<{ lookup: string }>(request, { action: "move-lookup", code });
      place = await askPlace(device.key, self.id);
      const started = now();
      if (!(await deps.registry.put(place.lookup, place.secret, await writeAsk(device.key, self.id, nonce, started)).catch(() => false))) {
        throw new Error("Could not reach the internet to ask your other device. Try again.");
      }
      let last = "";
      while (now() - started < ASK_WAIT_MS) {
        if (mine !== asking) return { ok: true, found: null };
        const listed = await deps.registry.resolve(lookup).catch(() => "");
        if (listed) {
          try {
            const answer = await call<{ found: FoundWorld }>(request, { action: "move-find", code, origins: [listed] });
            if (mine !== asking) {
              // Called off while it was being found.
              if (!receiving) await release();
              return { ok: true, found: null };
            }
            found = { name: answer.found.name };
            return { ok: true, found: answer.found };
          } catch (err) {
            // No room here, or an app here that is too old: no waiting helps.
            if (err instanceof Refusal && (err.status === 409 || err.status === 507)) throw err;
            last = said(err, "");
          }
        }
        await wait(ANSWER_POLL_MS);
      }
      throw new Error(last || "Your other device did not answer. Open the app there, then try again, or use a code.");
    } catch (err) {
      return mine === asking ? { ok: false, error: said(err, "The world could not be found.") } : { ok: true, found: null };
    } finally {
      // The place is the same for every ask: a newer one is left alone.
      if (place && (mine === asking || !receiving)) await deps.registry.drop(place.lookup, place.secret).catch(() => undefined);
      if (mine === asking && !found) receiving = false;
    }
  }

  // After the person's yes: fetches the world, swaps it in and opens it.
  async function take(): Promise<Outcome<{ owner: string; told: boolean }>> {
    if (!found) return { ok: false, error: "Enter the code again." };
    const { name } = found;
    let told = false;
    let secrets: Record<string, string> = {};
    let committed = false;
    try {
      const { request } = await deps.session();
      await runWorldJob(request, { action: "move-take", name }, deps.onPhase, wait, deps.now, TAKE_GIVE_UP_MS);
      const owner = await deps.adopt(async (admin, ownerPassword) => {
        const done = await call<{ owner: string; told: boolean; tableSecrets: Record<string, string>; device?: MetDevice | null }>(admin, {
          action: "move-commit",
          name,
          ownerPassword,
          device: await deps.devices.self(),
        });
        committed = true;
        told = done.told === true;
        secrets = done.tableSecrets ?? {};
        // At once, before the restart: from here on the world is this
        // device's, whatever happens to the rest.
        await deps.codes.keep(secrets);
        await deps.setMovedAt("");
        // Only when the other one heard: it keeps the same key then.
        if (told && isMetDevice(done.device)) await deps.devices.meet(done.device).catch(() => undefined);
        return { owner: done.owner };
      });
      return { ok: true, owner, told };
    } catch (err) {
      if (!committed) await release();
      return { ok: false, error: said(err, "The world could not be moved.") };
    } finally {
      found = null;
      receiving = false;
    }
  }

  async function release(): Promise<void> {
    const session = await deps.session().catch(() => null);
    await session?.request("POST", { action: "move-leave" }).catch(() => undefined);
  }

  async function leave(): Promise<void> {
    if (!receiving) return;
    asking += 1;
    await release();
    found = null;
    receiving = false;
  }

  return {
    start,
    cancel,
    arrived,
    keepCopy,
    find,
    bring,
    take,
    leave,
    status: () => status,
    // Whether this device's world has to stay awake for a move.
    busy: () => receiving || moveUnderWay(status),
  };
}
