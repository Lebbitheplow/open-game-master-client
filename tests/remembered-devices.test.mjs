import assert from "node:assert/strict";
import test from "node:test";
import {
  ASK_WAIT_MS,
  DEVICES_KEPT,
  askPlace,
  askedCode,
  computerName,
  createAskWatch,
  lookIsDue,
  meet,
  newAskNonce,
  parseDevices,
  phoneName,
  readAsk,
  writeAsk,
} from "../dist/shared/remembered-devices.js";
import { parseMoveInput } from "../dist/shared/world-move.js";
import { parseTableReply } from "../dist/shared/broker.js";

const KEY = "k".repeat(32);
const NOW = Date.UTC(2026, 11, 28, 20);
const device = (n, over = {}) => ({ id: `device-${n}-0123456789`, name: `Device ${n}`, key: KEY, trusted: true, ...over });
const MIN = 60_000;

test("a met device is a question until the player says it is theirs, and again when it comes under a new key", () => {
  let devices = meet([], device(1));
  assert.equal(devices[0].trusted, false);
  devices = devices.map((entry) => ({ ...entry, trusted: true }));
  devices = meet(devices, { ...device(1), name: "Renamed" });
  assert.deepEqual(devices, [{ id: device(1).id, name: "Renamed", key: KEY, trusted: true }]);
  // Somebody handed a world by code, who names a device of the player's.
  devices = meet(devices, { ...device(1), key: "n".repeat(32) });
  assert.deepEqual(devices.map(({ key, trusted }) => ({ key, trusted })), [{ key: "n".repeat(32), trusted: false }]);
  for (let n = 2; n < 12; n += 1) devices = meet(devices, device(n));
  assert.equal(devices.length, DEVICES_KEPT);
  assert.equal(parseDevices([device(1), { id: "x" }, { ...device(2), key: "" }, null]).length, 1);
  assert.deepEqual(parseDevices("nonsense"), []);
});

test("an ask is read only by the device that shares the key, while it is fresh", async () => {
  const nonce = newAskNonce();
  const ask = await writeAsk(KEY, "phone", nonce, NOW);
  assert.equal(new URL(ask).origin, ask, "the registry keeps it whole");
  assert.equal(parseTableReply({ code: "ABCDEFGH", url: ask }), ask);
  assert.equal(await readAsk(KEY, "phone", ask, NOW + ASK_WAIT_MS), nonce);
  assert.equal(await readAsk(KEY, "phone", ask, NOW + 12 * MIN), "", "one left lying about");
  assert.equal(await readAsk(KEY, "desk", ask, NOW), "", "another device's");
  assert.equal(await readAsk("x".repeat(32), "phone", ask, NOW), "");
  assert.equal(await readAsk(KEY, "phone", ask.replace(nonce, "0".repeat(16)), NOW), "");
  for (const other of ["", "https://quiet-owl.trycloudflare.com"]) assert.equal(await readAsk(KEY, "phone", other, NOW), "");
});

test("both sides work out the same place and the same code, and a new code each time", async () => {
  const one = newAskNonce();
  const code = await askedCode(KEY, one);
  assert.equal(parseMoveInput(code)?.code, code, "a move code like any other");
  assert.notEqual(await askedCode(KEY, newAskNonce()), code);
  const place = await askPlace(KEY, "phone");
  assert.match(place.lookup, /^[A-HJ-NP-Z2-9]{12}$/);
  assert.equal(place.secret.length, 64);
  assert.notEqual((await askPlace(KEY, "desk")).lookup, place.lookup, "each asks in a place of its own");
});

test("looking is often just after the device was left, seldom later, and never while it is used", () => {
  const due = (over) => lookIsDue({ now: NOW, lastUsed: NOW - 5 * MIN, lastLook: 0, devices: 1, ...over });
  assert.equal(due(), true);
  assert.equal(due({ devices: 0 }), false);
  assert.equal(due({ lastUsed: NOW - 3_000 }), false);
  assert.equal(due({ lastLook: NOW - 10_000 }), false);
  assert.equal(due({ lastLook: NOW - 21_000 }), true);
  assert.equal(due({ lastLook: NOW - 21_000, devices: 4 }), false, "the broker counts requests, not looks");
  assert.equal(due({ lastUsed: NOW - 60 * MIN, lastLook: NOW - 4 * MIN }), false);
  assert.equal(due({ lastUsed: NOW - 60 * MIN, lastLook: NOW - 6 * MIN }), true);
  // A whole day with nobody there.
  let looks = 0;
  for (let now = NOW, last = 0; now < NOW + 24 * 60 * MIN; now += 5_000) {
    if (lookIsDue({ now, lastUsed: NOW, lastLook: last, devices: 1 })) (last = now), (looks += 1);
  }
  assert.ok(looks < 350, `${looks} requests a day`);
});

test("the watch answers each ask once, and only from devices it is told to answer", async () => {
  let now = NOW;
  let devices = [device(1), device(2)];
  const registry = new Map();
  const asked = [];
  const looked = [];
  const watch = createAskWatch({
    answering: async () => devices,
    lastUsed: () => NOW - MIN,
    resolve: async (lookup) => (looked.push(lookup), registry.get(lookup) ?? ""),
    onAsk: async (from, nonce) => void asked.push([from.name, nonce]),
    now: () => now,
  });
  await watch.tick();
  assert.deepEqual([looked.length, asked.length], [2, 0]);
  const nonce = newAskNonce();
  registry.set((await askPlace(KEY, device(2).id)).lookup, await writeAsk(KEY, device(2).id, nonce, now));
  await watch.tick();
  assert.equal(looked.length, 2, "not due yet");
  now += 6_000;
  await watch.poke();
  assert.deepEqual(asked, [["Device 2", nonce]], "opening the app looks at once");
  now += 30_000;
  await watch.tick();
  assert.equal(asked.length, 1);
  devices = [];
  const before = looked.length;
  now += 30_000;
  await watch.poke();
  await watch.tick();
  assert.equal(looked.length, before, "a world that is not here is not asked about");
});

test("devices go by the names people know them by", () => {
  assert.equal(phoneName("Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A.250605; wv) AppleWebKit/537.36"), "Pixel 9");
  assert.equal(phoneName("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36"), "Phone");
  assert.equal(phoneName("something else"), "Phone");
  assert.equal(computerName("study-pc.local", false), "study-pc");
  assert.equal(computerName("steamdeck", true), "Steam Deck");
  assert.equal(computerName("", false), "Computer");
});
