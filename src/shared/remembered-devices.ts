// The player's own devices, which move the world between them without a code
// (src/shared/world-move.ts). Pure over injected I/O, for the desktop's main
// process and the phone's bridge alike.
//
// Two devices meet in a move by code: each learns the other's name, and both
// a key, inside what the two servers seal. Whether to keep it is asked on
// each of them, because a code can also hand a world to somebody else, and a
// remembered device may fetch the world whenever this app is open.
//
// To fetch it, the device without the world leaves an ask in the broker's
// table registry, under a name only the key leads to. The other one looks
// there now and then, and starts a move under a code both work out from the
// key and the ask. The registry holds addresses and nothing else, so the ask
// is shaped like one: a time, a one-off number and a signature, at a
// hostname that can never exist.
//
// Looking costs a request of a free tier every host shares, so it is done
// when somebody is likely to have switched devices: often in the minutes
// after this one was last used, seldom later, and at once when the app is
// opened or clicked on.

export interface MetDevice {
  id: string;
  name: string;
  key: string;
}

export interface RememberedDevice extends MetDevice {
  // The player said it is theirs. Until then it is only a question.
  trusted: boolean;
}

// What the screens are told: never the key.
export type DeviceView = Omit<RememberedDevice, "key">;

export const DEVICES_KEPT = 6;

export const viewDevice = ({ id, name, trusted }: RememberedDevice): DeviceView => ({ id, name, trusted });

export function parseDevices(raw: unknown): RememberedDevice[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is RememberedDevice => isMetDevice(entry))
    .map(({ id, name, key, trusted }) => ({ id, name, key, trusted: trusted === true }))
    .slice(0, DEVICES_KEPT);
}

export function isMetDevice(raw: unknown): raw is MetDevice {
  const { id, name, key } = (raw ?? {}) as Partial<MetDevice>;
  return typeof id === "string" && id.length >= 16 && typeof name === "string" && name !== "" && typeof key === "string" && key.length >= 32;
}

// A device just met in a move, newest first. One the player trusts stays so
// while it holds the key the two already share, which is what a move without
// a code goes by. A move by code hands out a new key, and whoever took the
// world says themselves which device they are: that is asked about again, or
// anybody who once learned a trusted device's id could stand in for it.
export function meet(devices: readonly RememberedDevice[], met: MetDevice): RememberedDevice[] {
  const known = devices.find((device) => device.id === met.id);
  const next = { id: met.id, name: met.name, key: met.key, trusted: known?.trusted === true && known.key === met.key };
  return [next, ...devices.filter((device) => device.id !== met.id)].slice(0, DEVICES_KEPT);
}

// ---------- the ask ----------

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const ASK = /^https:\/\/ask-([0-9a-z]{6,12})-([0-9a-f]{16})-([0-9a-f]{24})\.invalid$/;
// How long an ask stands, and how far apart the two devices' clocks may be.
export const ASK_WAIT_MS = 6 * 60_000;
const CLOCKS_APART_MS = 5 * 60_000;

async function sign(key: string, words: string): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const hmac = await crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", hmac, encoder.encode(words)));
}

const hex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

async function twelve(key: string, words: string): Promise<string> {
  return [...(await sign(key, words)).subarray(0, 12)].map((byte) => ALPHABET[byte % ALPHABET.length]).join("");
}

// Where the device `asker` leaves its asks, and what claims that place.
export async function askPlace(key: string, asker: string): Promise<{ lookup: string; secret: string }> {
  return { lookup: await twelve(key, `ask-at:${asker}`), secret: hex(await sign(key, `ask-secret:${asker}`)) };
}

export function newAskNonce(): string {
  return hex(crypto.getRandomValues(new Uint8Array(8)));
}

export async function writeAsk(key: string, asker: string, nonce: string, now: number): Promise<string> {
  const time = now.toString(36);
  return `https://ask-${time}-${nonce}-${hex(await sign(key, `ask:${asker}:${time}:${nonce}`)).slice(0, 24)}.invalid`;
}

// The nonce of a standing ask; "" for one that is old, forged or no ask.
export async function readAsk(key: string, asker: string, raw: string, now: number): Promise<string> {
  const [, time, nonce] = ASK.exec(raw) ?? [];
  if (!time || !nonce) return "";
  if (Math.abs(now - parseInt(time, 36)) > ASK_WAIT_MS + CLOCKS_APART_MS) return "";
  return (await writeAsk(key, asker, nonce, parseInt(time, 36))) === raw ? nonce : "";
}

// The code of the move an ask leads to.
export function askedCode(key: string, nonce: string): Promise<string> {
  return twelve(key, `code:${nonce}`);
}

// ---------- looking for asks ----------

// Somebody at the keyboard is not at the other device.
const AT_IT_MS = 20_000;
const JUST_LEFT_MS = 15 * 60_000;
const OFTEN_MS = 20_000;
const SELDOM_MS = 5 * 60_000;
export const LOOK_TICK_MS = 5_000;

export function lookIsDue(input: { now: number; lastUsed: number; lastLook: number; devices: number }): boolean {
  if (!input.devices) return false;
  const idle = input.now - input.lastUsed;
  if (idle < AT_IT_MS) return false;
  // One request per device each time, and the broker counts them per minute.
  const every = idle < JUST_LEFT_MS ? Math.max(OFTEN_MS, input.devices * 10_000) : SELDOM_MS;
  return input.now - input.lastLook >= every;
}

export interface AskWatchDeps {
  // The devices to answer; none while this one has no world to give.
  answering(): Promise<readonly RememberedDevice[]>;
  // When this device was last used.
  lastUsed(): number;
  resolve(lookup: string): Promise<string>;
  onAsk(device: RememberedDevice, nonce: string): Promise<void>;
  now?(): number;
}

export function createAskWatch(deps: AskWatchDeps) {
  const now = deps.now ?? Date.now;
  let lastLook = 0;
  let looking = false;
  // Each ask is answered once, however long it stands.
  const answered = new Set<string>();

  async function look(atOnce: boolean): Promise<void> {
    if (looking) return;
    looking = true;
    try {
      const devices = await deps.answering();
      const due = atOnce ? devices.length > 0 && now() - lastLook >= LOOK_TICK_MS : lookIsDue({ now: now(), lastUsed: deps.lastUsed(), lastLook, devices: devices.length });
      if (!due) return;
      lastLook = now();
      for (const device of devices) {
        const { lookup } = await askPlace(device.key, device.id);
        const nonce = await readAsk(device.key, device.id, await deps.resolve(lookup).catch(() => ""), now());
        if (!nonce || answered.has(nonce)) continue;
        answered.add(nonce);
        await deps.onAsk(device, nonce);
        return;
      }
    } finally {
      looking = false;
    }
  }

  return {
    // On a clock of LOOK_TICK_MS, which is free: it mostly decides not to.
    tick: () => look(false),
    // The app was opened or clicked on.
    poke: () => look(true),
  };
}

// A phone's model, out of its web view's user agent.
export function phoneName(userAgent: string): string {
  const model = /Android [^;)]+; ([^;)]+?)(?: Build\/[^;)]*)?(?:; wv)?\)/.exec(userAgent)?.[1]?.trim() ?? "";
  return model && model !== "K" ? model.slice(0, 40) : "Phone";
}

// A computer's own name, without the network's ending.
export function computerName(hostname: string, isDeck: boolean): string {
  if (isDeck) return "Steam Deck";
  return hostname.replace(/\.(local|lan|home|localdomain)$/i, "").trim().slice(0, 40) || "Computer";
}
