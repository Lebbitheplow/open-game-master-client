// Settings, Move your world: straight to or from another device with a code
// (src/shared/world-move.ts). The old device shows the code, the new one
// takes it, says what it would bring and what it would replace, and only
// then fetches it. Everything is kept outside the card, which is painted
// anew on every status event of the world.
import { shellButton as button, el, shellElement, shellInput, spinner } from "./dom.js";
import { isGameShowing } from "./game-screen.js";
import { currentShellLanguage, formatShellText, localizeShellComputed, localizeShellPlaceholder, shellText } from "./shell-language.js";
import { refresh, refreshFeed, state } from "./state.js";
import { encodeQr, qrSvg } from "../shared/qr.js";
import { MOVE_IDLE, aheadTitles, groupMoveCode, losesPlay, moveUnderWay, type FoundWorld, type WorldMoveStatus } from "../shared/world-move.js";
import { describePreview, formatBytes } from "../shared/world-transfer.js";

type Receive =
  | { kind: "closed" }
  | { kind: "code"; error: string }
  | { kind: "finding" }
  | { kind: "confirm"; found: FoundWorld }
  | { kind: "taking" }
  | { kind: "here"; owner: string; told: boolean }
  | { kind: "failed"; message: string };

let send: WorldMoveStatus = MOVE_IDLE;
let receive: Receive = { kind: "closed" };
let typed = "";
let phase = "";
let phaseText: HTMLElement | null = null;
let cancelling = false;
// Bumped by a Cancel, so the fetch it ends does not come back as a failure.
let turn = 0;
let repaint: (() => void) | null = null;

// From here the world goes in, and there is nothing left to cancel.
const PAST_CANCEL = ["Swapping your world in", "Restarting your world"];

const paint = (): void => repaint?.();

export function moveWorldBusy(): boolean {
  return moveUnderWay(send) || !["closed", "code", "here", "failed"].includes(receive.kind);
}

export function moveWorldOffered(): boolean {
  return !!window.odm.localMoveStart && !!window.odm.localMoveFind && !!window.odm.localMoveTake;
}

export function worldMoveChanged(next: WorldMoveStatus): void {
  const before = send;
  send = next;
  // Only the words of a step or the percentage: changed where they stand.
  if (before.state === next.state && phaseText?.isConnected && (next.state === "preparing" || next.state === "sending")) {
    const text = phaseText;
    localizeShellComputed(text, sendingText);
    return;
  }
  if (next.state === "moved") void refresh().then(() => refreshFeed());
  paint();
}

export function worldMovePhase(next: string): void {
  if (receive.kind !== "taking") return;
  const last = PAST_CANCEL.includes(next) && !PAST_CANCEL.includes(phase);
  phase = next;
  if (last) {
    paint();
    return;
  }
  if (phaseText?.isConnected) localizeShellComputed(phaseText, phaseLine);
}

const phaseLine = (): string => {
  const percent = /^Downloading: (\d+)%$/.exec(phase)?.[1];
  return percent ? formatShellText("Downloading: {percent}%", { percent }) : `${shellText(phase)}...`;
};

const sendingText = (): string =>
  send.state === "sending"
    ? formatShellText("Sending your world: {percent}%", { percent: send.percent })
    : `${shellText(send.phase)}...`;

function setReceive(next: Receive): void {
  receive = next;
  paint();
}

const day = (iso: string): string =>
  Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleDateString(currentShellLanguage(), { dateStyle: "medium" }) : "";

const moment = (iso: string): string =>
  Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleString(currentShellLanguage(), { dateStyle: "medium", timeStyle: "short" }) : "";

// What is lost here when the world comes, before anything does.
function replacedLines({ replaces, lastPlayed }: FoundWorld): HTMLElement[] {
  if (!replaces.campaigns) return [];
  if (!losesPlay({ replaces })) return [shellElement("p", "hint", "This device has an older copy of the same world, which it replaces.")];
  const lines: HTMLElement[] = [];
  const { ahead, onlyHere } = replaces;
  const newest = ahead[0];
  if (newest) {
    lines.push(
      localizeShellComputed(el("p", "hint warn"), () =>
        formatShellText("Played on this device too, last on {here}: {titles}. The world you are bringing does not have that.", {
          here: moment(newest.lastPlayed),
          titles: aheadTitles(ahead, currentShellLanguage()),
        }),
      ),
    );
    if (lastPlayed) {
      lines.push(localizeShellComputed(el("p", "hint"), () => formatShellText("It was last played on {there}.", { there: moment(lastPlayed) })));
    }
    lines.push(shellElement("p", "hint", "To keep what was played here, cancel, and send this device's world to the other one instead."));
  }
  if (onlyHere) {
    lines.push(localizeShellComputed(el("p", "hint warn"), () => formatShellText("Campaigns only on this device that it replaces: {count}.", { count: onlyHere })));
  }
  lines.push(shellElement("p", "hint", "What it replaces is set aside here until your next move or import."));
  return lines;
}

export function movedLine(): HTMLElement {
  return localizeShellComputed(el("p"), () => formatShellText("Your world moved to another device on {date}.", { date: day(state.local.movedAt ?? "") }));
}

export const MOVED_WARNING =
  "This copy stayed behind. Played on both devices, the two never join up again, and friends' room codes lead to whichever was shared last.";

function working(text: () => string): HTMLElement {
  const line = el("p", "hint memory-working");
  phaseText = localizeShellComputed(el("span"), text);
  line.append(spinner(), phaseText);
  return line;
}

function actions(...buttons: (HTMLElement | null)[]): HTMLElement {
  const wrap = el("div", "transfer-actions");
  wrap.append(...buttons.filter((entry): entry is HTMLElement => !!entry));
  return wrap;
}

function cancelSending(): HTMLButtonElement {
  const cancel = button("secondary", "Cancel", () => {
    cancelling = true;
    paint();
    void window.odm.localMoveCancel?.().finally(() => {
      cancelling = false;
      paint();
    });
  });
  cancel.disabled = cancelling;
  return cancel;
}

function sendNodes(): HTMLElement[] {
  switch (send.state) {
    case "preparing":
      return [working(sendingText), actions(cancelSending())];
    case "ready": {
      const nodes: HTMLElement[] = [
        shellElement("p", "", send.code ? "On your other device, open Settings, Move your world, then Receive, and type this code or scan it." : "On your other device, open Settings, Move your world, then Receive, and scan this code."),
      ];
      if (send.code) {
        const code = el("p", "move-code", groupMoveCode(send.code));
        localizeAria(code);
        nodes.push(code);
      }
      const frame = el("div", "qr-frame");
      frame.innerHTML = qrSvg(encodeQr(send.link));
      const panel = el("div", "qr-panel");
      panel.append(frame);
      nodes.push(panel);
      if (send.reach === "wifi") nodes.push(shellElement("p", "hint warn", "Both devices have to be on the same Wi-Fi: this one could not be reached from further away."));
      if (send.reach === "opening") nodes.push(working(() => `${shellText("Works on this Wi-Fi now. Opening the way from further away")}...`));
      nodes.push(
        shellElement("p", "hint", "Anyone with the code can take your world. It works once, for 10 minutes. Until then nobody can play here, friends included."),
        actions(cancelSending()),
      );
      return nodes;
    }
    case "sending":
      return [working(sendingText), shellElement("p", "hint", "Keep both apps open until this finishes."), actions(cancelSending())];
    case "unsure":
      return [
        shellElement("p", "", "Your world was sent, but the other device never said it arrived. Is it there?"),
        actions(
          button("primary", "It is there", () => void window.odm.localMoveArrived?.()),
          button("secondary", "Keep playing here", () => void window.odm.localMoveCancel?.()),
        ),
      ];
    case "expired":
      return [shellElement("p", "hint", "Nobody used the code in time. Your world is still here.")];
    case "error":
      return [localizeShellComputed(el("p", "error tt-shake"), () => shellText(send.error))];
    case "moved":
    case "idle":
      return state.local.movedAt
        ? [
            movedLine(),
            shellElement("p", "hint", "Friends join there with the same room codes, once you share it from that device."),
            shellElement("p", "hint", MOVED_WARNING),
            actions(button("secondary", "Open this copy anyway", () => void keepCopy())),
          ]
        : [];
  }
}

function localizeAria(code: HTMLElement): void {
  // Read out letter by letter, not as a word.
  code.setAttribute("aria-label", [...send.code].join(" "));
}

export async function keepCopy(): Promise<void> {
  await window.odm.localMoveKeepCopy?.();
  send = MOVE_IDLE;
  await refresh();
  paint();
}

async function find(code: string): Promise<void> {
  if (!window.odm.localMoveFind || receive.kind === "finding") return;
  setReceive({ kind: "finding" });
  const result = await window.odm.localMoveFind(code);
  setReceive(result.ok ? { kind: "confirm", found: result.found } : { kind: "code", error: result.error });
}

async function scan(): Promise<void> {
  const result = await window.odm.localMoveScan?.();
  if (!result) return;
  if (!result.ok) setReceive({ kind: "code", error: result.error });
  else if (result.code) await find(result.code);
}

async function take(): Promise<void> {
  if (!window.odm.localMoveTake || receive.kind !== "confirm" || isGameShowing()) return;
  phase = "Downloading";
  const mine = (turn += 1);
  setReceive({ kind: "taking" });
  const result = await window.odm.localMoveTake();
  if (!result.ok && mine !== turn) return;
  typed = "";
  receive = result.ok ? { kind: "here", owner: result.owner, told: result.told } : { kind: "failed", message: result.error };
  await refresh();
  void refreshFeed();
  paint();
}

function leave(): void {
  typed = "";
  turn += 1;
  void window.odm.localMoveLeave?.();
  setReceive({ kind: "closed" });
}

function receiveNodes(): HTMLElement[] {
  switch (receive.kind) {
    case "closed":
      return [];
    case "code": {
      const form = el("form", "move-form");
      const [label, field] = shellInput("Code from your other device", "text", typed);
      localizeShellPlaceholder(field, "XXXX-XXXX-XXXX");
      field.autocomplete = "off";
      field.autocapitalize = "characters";
      field.spellcheck = false;
      field.maxLength = 40;
      const submit = button("primary", "Find world");
      submit.type = "submit";
      field.addEventListener("input", () => (typed = field.value));
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void find(field.value);
      });
      form.append(
        label,
        actions(submit, window.odm.localMoveScan ? button("secondary", "Scan a QR code", () => void scan(), "qr") : null, button("quiet", "Cancel", leave)),
      );
      const hint = shellElement("p", "hint", "On the device that has the world: Settings, Move your world, then Send.");
      const failed = receive.error ? [localizeShellComputed(el("p", "error tt-shake"), errorText(receive.error))] : [];
      return [hint, form, ...failed];
    }
    case "finding":
      return [working(() => `${shellText("Looking for your other device")}...`)];
    case "confirm": {
      const { found } = receive;
      // The way back comes first when something would be lost.
      const loses = losesPlay(found);
      const bring = loses
        ? button("secondary", "Bring it here and replace mine", () => void take())
        : button("primary", "Bring it here", () => void take(), "download");
      const cancel = button(loses ? "primary" : "secondary", "Cancel", leave);
      const nodes: HTMLElement[] = [
        shellElement("p", "", "Bring this world to this device?"),
        localizeShellComputed(el("p", "hint"), () => describePreview(found, currentShellLanguage(), formatShellText)),
        localizeShellComputed(el("p", "hint"), () =>
          formatShellText(found.nearby ? "{size}, over your Wi-Fi." : "{size}, over the internet.", { size: formatBytes(found.bytes) }),
        ),
        shellElement("p", "hint", "Friends stay in their campaigns and signed in, and the room codes stay the same."),
      ];
      nodes.push(...replacedLines(found));
      if (isGameShowing()) {
        bring.disabled = true;
        nodes.push(shellElement("p", "hint warn", "Leave the table first: the world restarts to take the new one in."));
      }
      return [...nodes, loses ? actions(cancel, bring) : actions(bring, cancel)];
    }
    case "taking":
      return [working(phaseLine), shellElement("p", "hint", "Keep both apps open until this finishes."), ...(PAST_CANCEL.includes(phase) ? [] : [actions(button("secondary", "Cancel", leave))])];
    case "here": {
      const { owner, told } = receive;
      const nodes = [
        localizeShellComputed(el("p", "hint"), () => formatShellText("Your world is in place, and you play as {owner}. If it used an AI key, enter it again in Story AI.", { owner })),
        shellElement("p", "hint", "Share it from this device and friends join with the room codes they already have."),
      ];
      if (!told) nodes.push(shellElement("p", "hint warn", "The old device could not be told. If it asks whether the world arrived, say it did."));
      return nodes;
    }
    case "failed":
      return [localizeShellComputed(el("p", "error tt-shake"), errorText(receive.message))];
  }
}

const errorText = (message: string) => () => shellText(message);

// The two rows and what is happening under them, for the Move your world
// card. `quiet` says the file half of the card is not busy; `painted` lets
// that half follow this one.
export function moveWorldRows(
  row: (label: string, control: HTMLElement) => HTMLElement,
  quiet: () => boolean,
  painted: () => void,
): { nodes: HTMLElement[]; paint: () => void } {
  const sendButton = button("secondary", "Send", () => {
    receive = { kind: "closed" };
    send = { ...MOVE_IDLE, state: "preparing", phase: "Getting your world ready" };
    paint();
    void window.odm.localMoveStart?.().then((result) => {
      if (!result.ok) worldMoveChanged({ ...MOVE_IDLE, state: "error", error: result.error });
    });
  }, "share");
  const receiveButton = button("secondary", "Receive", () => {
    if (send.state !== "moved") send = MOVE_IDLE;
    setReceive({ kind: "code", error: "" });
    status.querySelector("input")?.focus();
  }, "download");
  const status = el("div", "memory-status");
  status.setAttribute("aria-live", "polite");
  const card = [row("To another device, with a code", sendButton), row("From another device, with a code", receiveButton), status];

  const mine = (): void => {
    if (!status.isConnected && status.childElementCount) return;
    const busy = moveWorldBusy() || !quiet();
    sendButton.disabled = busy || state.local.firstRun || !!state.local.movedAt || isGameShowing();
    receiveButton.disabled = busy;
    painted();
    const nodes = receive.kind === "closed" ? sendNodes() : receiveNodes();
    if (!nodes.length) {
      status.replaceChildren();
      return;
    }
    const line = el("div", "memory-line");
    line.append(...nodes);
    status.replaceChildren(line);
  };
  repaint = mine;
  mine();
  return { nodes: card, paint: mine };
}
