import assert from "node:assert/strict";
import test from "node:test";
import { aheadTitles, createWorldMove, groupMoveCode, losesPlay, moveLink, moveUnderWay, parseMoveInput } from "../dist/shared/world-move.js";

const CODE = "ABCDEFGHJKMN";
const LAN = "http://192.168.1.20:3005";
const PUBLIC = "https://quiet-owl.trycloudflare.com";

// Two halves of a device: what the move opened and shut, and a server whose
// move the test steers.
function device(over = {}) {
  const log = [];
  const seen = [];
  const at = { lan: false, tunnel: false, held: false, movedAt: "", registry: new Map(), kept: null, letGo: false };
  const server = { move: null, posts: [], reply: {}, ...over.server };
  const request = async (method, body) => {
    if (method === "GET") {
      if (server.down) throw new Error("fetch failed");
      return { status: 200, data: { move: server.move, job: server.job } };
    }
    server.posts.push(body);
    if (body.action === "move-offer") {
      server.move = { state: "ready", phase: "", code: CODE, lookup: "LOOKUPLOOKUP", bytes: 100, sentBytes: 0, error: "" };
    }
    if (body.action === "move-withdraw" || body.action === "move-leave") server.move = null;
    const reply = server.reply[body.action];
    return typeof reply === "function" ? reply(body) : reply ?? { status: 200, data: {} };
  };
  let secret = 0;
  const deps = {
    session: async () => ({ origin: "http://127.0.0.1:3005", request }),
    lan: {
      shared: async () => at.lan,
      share: async (on) => void ((at.lan = on), log.push(`lan ${on}`)),
      origin: async () => (at.lan ? LAN : ""),
    },
    tunnel: {
      running: () => at.tunnel,
      start: async () => ((at.tunnel = true), PUBLIC),
      stop: async () => void ((at.tunnel = false), log.push("tunnel stop")),
    },
    codes: {
      hold: async (on) => void ((at.held = on), log.push(`hold ${on}`)),
      owned: async () => ["ROOM01", "ROOM02"],
      secretFor: async (code) => `secret-of-${code}`,
      keep: async (secrets) => void (at.kept = secrets),
      letGo: async () => void ((at.letGo = true), log.push("let go")),
    },
    registry: {
      put: async (lookup, key, url) => (at.registry.set(lookup, { key, url }), true),
      drop: async (lookup) => void at.registry.delete(lookup),
      resolve: async (lookup) => at.registry.get(lookup)?.url ?? "",
    },
    setMovedAt: async (iso) => void (at.movedAt = iso),
    adopt: async (commit) => (await commit(request, "new-password")).owner,
    randomSecret: () => `random-${(secret += 1)}`,
    emit: (status) => seen.push(status),
    onPhase: () => {},
    wait: () => new Promise((resolve) => setImmediate(resolve)),
    now: () => Date.UTC(2026, 11, 28),
    ...over.deps?.(at, log),
  };
  return { move: createWorldMove(deps), at, log, seen, server };
}

async function until(done) {
  for (let turn = 0; turn < 500; turn += 1) {
    if (done()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail("it never happened");
}

const shut = (at) => assert.deepEqual([at.lan, at.tunnel, at.held, at.registry.size], [false, false, false, 0]);

test("a code is read as typed, grouped, or from the QR's link", () => {
  assert.equal(groupMoveCode(CODE), "ABCD-EFGH-JKMN");
  assert.deepEqual(parseMoveInput(" abcd-efgh jkmn "), { code: CODE, origins: [] });
  assert.deepEqual(parseMoveInput(moveLink(CODE, [LAN, PUBLIC])), { code: CODE, origins: [LAN, PUBLIC] });
  assert.deepEqual(parseMoveInput(`odm://move?c=${CODE}&a=javascript:alert(1)`), { code: CODE, origins: [] });
  for (const wrong of ["", "ABCD", "ABCDEFGHJKL1", "odm://join?c=" + CODE, "https://move/?c=" + CODE, null, 7]) {
    assert.equal(parseMoveInput(wrong), null, String(wrong));
  }
});

test("sending opens both ways, takes the friends' codes offline, and sends their secrets along", async () => {
  const { move, at, server, seen } = device();
  const first = (await move.start()).status;
  // The Wi-Fi does not wait for the tunnel.
  assert.deepEqual([first.state, first.code, first.reach], ["ready", CODE, "opening"]);
  assert.deepEqual(parseMoveInput(first.link).origins, [LAN]);
  await until(() => move.status().reach === "anywhere");
  const status = move.status();
  assert.deepEqual(parseMoveInput(status.link).origins, [LAN, PUBLIC]);
  assert.deepEqual([at.lan, at.tunnel, at.held], [true, true, true]);
  assert.equal(at.registry.get("LOOKUPLOOKUP").url, PUBLIC);
  assert.deepEqual(server.posts[0], {
    action: "move-offer",
    tableSecrets: { ROOM01: "secret-of-ROOM01", ROOM02: "secret-of-ROOM02" },
    lanOrigins: [LAN],
  });
  assert.equal(move.busy(), true);

  server.move = { ...server.move, state: "sending", sentBytes: 50 };
  await until(() => seen.at(-1).percent === 50);
  server.move = { ...server.move, state: "moved" };
  await until(() => seen.at(-1).state === "moved" && !move.busy());
  assert.equal(at.movedAt, "2026-12-28T00:00:00.000Z");
  // The codes are the new device's: taking them offline here would take them
  // offline there.
  assert.equal(at.letGo, true);
  shut(at);
});

test("a world that left is not shared from here any more, though the player had shared it", async () => {
  const { move, at, server, seen } = device();
  at.lan = true;
  at.tunnel = true;
  await move.start();
  server.move = { ...server.move, state: "moved" };
  await until(() => seen.at(-1).state === "moved");
  shut(at);
});

test("cancelling leaves the player's own sharing as it was", async () => {
  const { move, at, server } = device();
  at.lan = true;
  at.tunnel = true;
  await move.start();
  await move.cancel();
  assert.deepEqual([at.lan, at.tunnel, at.held, at.movedAt, at.letGo], [true, true, false, "", false]);
  assert.equal(at.registry.size, 0);
  assert.equal(server.posts.at(-1).action, "move-withdraw");
  assert.equal(move.status().state, "idle");
});

test("cancelling while the tunnel is still opening does not leave one behind", async () => {
  let opened;
  const { move, at } = device({
    deps: (at) => ({
      tunnel: {
        running: () => at.tunnel,
        start: () => new Promise((resolve) => (opened = () => ((at.tunnel = true), resolve(PUBLIC)))),
        stop: async () => {
          opened?.();
          at.tunnel = false;
        },
      },
    }),
  });
  const starting = move.start();
  await until(() => !!opened);
  await move.cancel();
  await starting;
  shut(at);
  assert.equal(move.status().state, "idle");
  assert.equal(move.busy(), false);
});

test("with no Wi-Fi the code waits for the tunnel", async () => {
  const { move, at } = device({ deps: (at) => ({ lan: { shared: async () => at.lan, share: async (on) => void (at.lan = on), origin: async () => "" } }) });
  const { status } = await move.start();
  assert.deepEqual([status.state, status.code, status.reach], ["ready", CODE, "anywhere"]);
  assert.deepEqual(parseMoveInput(status.link).origins, [PUBLIC]);
  assert.equal(at.registry.get("LOOKUPLOOKUP").url, PUBLIC);
  await move.cancel();
  shut(at);
});

test("a code nobody used, and one that lost its device at the end", async () => {
  const expired = device();
  await expired.move.start();
  expired.server.move = { ...expired.server.move, state: "expired" };
  await until(() => expired.seen.at(-1).state === "expired");
  shut(expired.at);
  assert.equal(expired.at.movedAt, "");

  const unsure = device();
  await unsure.move.start();
  unsure.server.move = { ...unsure.server.move, state: "unsure" };
  await until(() => unsure.seen.at(-1).state === "unsure");
  // Undecided: still held, so the two copies cannot both be played.
  assert.equal(moveUnderWay(unsure.move.status()), true);
  assert.equal(unsure.at.held, true);
  assert.deepEqual(await unsure.move.arrived(), { ok: true });
  assert.notEqual(unsure.at.movedAt, "");
  shut(unsure.at);
  await unsure.move.keepCopy();
  assert.equal(unsure.at.movedAt, "");
});

test("without the internet the QR still works on one Wi-Fi, and with neither it says so", async () => {
  const offline = () => ({
    tunnel: { running: () => false, start: async () => Promise.reject(new Error("no cloudflared")), stop: async () => {} },
    registry: { put: async () => false, drop: async () => {}, resolve: async () => "" },
  });
  const near = device({ deps: offline });
  const { status } = await near.move.start();
  assert.equal(status.state, "ready");
  assert.equal(status.code, "", "a code nobody can look up is not shown");
  await until(() => near.move.status().reach === "wifi");
  assert.deepEqual(parseMoveInput(near.move.status().link), { code: CODE, origins: [LAN] });
  await near.move.cancel();

  const alone = device({
    deps: (at) => ({ ...offline(), lan: { shared: async () => at.lan, share: async (on) => void (at.lan = on), origin: async () => "" } }),
  });
  const refused = await alone.move.start();
  assert.equal(refused.ok, false);
  assert.match(refused.error, /not on a network/);
  shut(alone.at);
});

test("a server from before moves asks for an update", async () => {
  const { move, at } = device({ server: { reply: { "move-offer": { status: 400, data: { error: "Unknown action." } } } } });
  const refused = await move.start();
  assert.match(refused.error, /too old to move worlds/);
  shut(at);
});

const FOUND = { name: "move-1.tar.gz", nearby: true, bytes: 5, serverVersion: "0.50.0", createdAt: "", owner: "Mira", lastPlayed: "", counts: {}, replaces: { campaigns: 0, onlyHere: 0, ahead: [] } };
const receiver = (reply = {}) =>
  device({
    server: {
      reply: {
        "move-lookup": { status: 200, data: { lookup: "LOOKUPLOOKUP" } },
        "move-find": { status: 200, data: { found: FOUND } },
        "move-commit": { status: 200, data: { owner: "Mira", told: true, tableSecrets: { ROOM01: "secret-of-ROOM01" } } },
        ...reply,
      },
    },
  });

test("receiving looks the code up, fetches after the yes, and keeps the friends' room codes", async () => {
  const { move, at, server } = receiver();
  at.registry.set("LOOKUPLOOKUP", { url: PUBLIC });
  at.movedAt = "2026-12-01T00:00:00.000Z";
  const result = await move.find("abcd-efgh-jkmn");
  assert.deepEqual(result, { ok: true, found: FOUND });
  assert.deepEqual(server.posts.at(-1), { action: "move-find", code: CODE, origins: [PUBLIC] });
  assert.equal(move.busy(), true);
  assert.match((await move.start()).error, /taking a world in/);

  server.job = { id: "j1", kind: "receive", done: true, phase: "Ready", error: "" };
  const taken = await move.take();
  assert.deepEqual(taken, { ok: true, owner: "Mira", told: true });
  assert.deepEqual(at.kept, { ROOM01: "secret-of-ROOM01" });
  assert.equal(at.movedAt, "", "a world that comes back is at home here again");
  assert.equal(move.busy(), false);
});

test("a code nobody offers, a wrong one, and a changed mind", async () => {
  const { move, server } = receiver();
  assert.match((await move.find("hello")).error, /12 letters and numbers/);
  assert.match((await move.find(CODE)).error, /No device is sending/);
  assert.equal(move.busy(), false);
  assert.equal((await move.find(moveLink(CODE, [LAN]))).ok, true);
  await move.leave();
  assert.equal(server.posts.at(-1).action, "move-leave");
  assert.equal(move.busy(), false);
  assert.equal((await move.take()).ok, false);
});

test("only what the coming world lacks counts as lost", () => {
  const replaces = (over) => ({ replaces: { campaigns: 2, onlyHere: 0, ahead: [], ...over } });
  assert.equal(losesPlay(replaces()), false, "an older copy of the same world");
  assert.equal(losesPlay(replaces({ onlyHere: 1 })), true);
  const ahead = ["The Hollow Crown", "Salt", "Ember", "Tide", "Ash"].map((title) => ({ title, lastPlayed: "" }));
  assert.equal(losesPlay(replaces({ ahead })), true);
  assert.equal(aheadTitles(ahead.slice(0, 2), "en"), "The Hollow Crown, Salt");
  assert.equal(aheadTitles(ahead, "en"), "The Hollow Crown, Salt, Ember, +2");
});
