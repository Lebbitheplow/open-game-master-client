import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

// Discord's Rich Presence: the local RPC framing and socket search
// (src/main/discord-ipc.ts) against a stand-in Discord, and the presence
// that follows the Settings switch and the table (src/main/discord-presence.ts).

const require = createRequire(import.meta.url);
const { connectDiscord, decodeFrames, discordSocketPaths, encodeFrame } = require("../dist/main/discord-ipc.js");
const { DISCORD_APPLICATION_ID, DiscordPresence, presenceActivity } = require("../dist/main/discord-presence.js");

test("frames carry the opcode and the JSON's byte length, and split where they end", () => {
  const one = encodeFrame(1, { cmd: "SET_ACTIVITY", text: "é" });
  assert.equal(one.readUInt32LE(0), 1);
  assert.equal(one.readUInt32LE(4), one.length - 8);
  const two = encodeFrame(3, { n: 2 });
  const joined = Buffer.concat([one, two.subarray(0, 5)]);
  const { frames, rest } = decodeFrames(joined);
  assert.deepEqual(frames, [{ op: 1, data: { cmd: "SET_ACTIVITY", text: "é" } }]);
  assert.equal(rest.length, 5);
  const after = decodeFrames(Buffer.concat([rest, two.subarray(5)]));
  assert.deepEqual(after.frames, [{ op: 3, data: { n: 2 } }]);
  assert.equal(after.rest.length, 0);
});

test("Discord is looked for where each install keeps its socket", () => {
  const linux = discordSocketPaths("linux", { XDG_RUNTIME_DIR: "/run/user/1000" });
  assert.equal(linux[0], "/run/user/1000/discord-ipc-0");
  assert.ok(linux.includes("/run/user/1000/app/com.discordapp.Discord/discord-ipc-0"));
  assert.ok(linux.includes("/run/user/1000/snap.discord/discord-ipc-9"));
  assert.ok(linux.includes("/tmp/discord-ipc-0"));
  const mac = discordSocketPaths("darwin", { TMPDIR: "/var/folders/x/T/" });
  assert.ok(mac.includes("/var/folders/x/T/discord-ipc-0"));
  assert.ok(!mac.some((p) => p.includes("com.discordapp.Discord")));
  const windows = discordSocketPaths("win32", {});
  assert.deepEqual(windows.slice(0, 2), ["\\\\?\\pipe\\discord-ipc-0", "\\\\?\\pipe\\discord-ipc-1"]);
  assert.equal(windows.length, 10);
});

// A stand-in Discord: answers the handshake with READY, records frames.
function fakeDiscord(socketPath, { ready = true } = {}) {
  const received = [];
  const sockets = [];
  const server = net.createServer((socket) => {
    sockets.push(socket);
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      const { frames, rest } = decodeFrames(Buffer.concat([pending, chunk]));
      pending = rest;
      for (const frame of frames) {
        received.push(frame);
        if (frame.op === 0 && ready) socket.write(encodeFrame(1, { cmd: "DISPATCH", evt: "READY", data: { v: 1 } }));
        if (frame.op === 0 && !ready) socket.write(encodeFrame(2, { code: 4000, message: "Invalid Client ID" }));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(socketPath, () => resolve({ server, received, sockets }));
  });
}

const waitFor = async (check) => {
  for (let i = 0; i < 100 && !check(); i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.ok(check());
};

test("the app says hello, sets the activity, answers a ping and clears on close", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ogm-discord-"));
  const socketPath = path.join(dir, "discord-ipc-1");
  const discord = await fakeDiscord(socketPath);
  try {
    const missing = path.join(dir, "discord-ipc-0");
    const connection = await connectDiscord(DISCORD_APPLICATION_ID, [missing, socketPath], { pid: 4242 });
    assert.ok(connection);
    assert.deepEqual(discord.received[0], { op: 0, data: { v: 1, client_id: DISCORD_APPLICATION_ID } });

    connection.setActivity(presenceActivity(true, 1000));
    await waitFor(() => discord.received.length === 2);
    const set = discord.received[1];
    assert.equal(set.op, 1);
    assert.equal(set.data.cmd, "SET_ACTIVITY");
    assert.equal(set.data.args.pid, 4242);
    assert.equal(set.data.args.activity.details, "At the table");
    assert.deepEqual(set.data.args.activity.assets, { large_image: "logo", large_text: "Open Game Master" });
    assert.equal(typeof set.data.nonce, "string");

    discord.sockets[0].write(encodeFrame(3, { ping: 7 }));
    await waitFor(() => discord.received.length === 3);
    assert.deepEqual(discord.received[2], { op: 4, data: { ping: 7 } });

    let closed = false;
    connection.onClose(() => {
      closed = true;
    });
    discord.sockets[0].destroy();
    await waitFor(() => closed);
  } finally {
    discord.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("no Discord, or one that turns the app away, is no connection", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ogm-discord-"));
  const socketPath = path.join(dir, "discord-ipc-0");
  try {
    assert.equal(await connectDiscord(DISCORD_APPLICATION_ID, [socketPath], { pid: 1 }), null);
    const discord = await fakeDiscord(socketPath, { ready: false });
    const lines = [];
    assert.equal(await connectDiscord(DISCORD_APPLICATION_ID, [socketPath], { pid: 1, log: (l) => lines.push(l) }), null);
    assert.match(lines[0], /Invalid Client ID/);
    discord.server.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A presence with stand-in connections and a hand-run timer.
function harness(results) {
  const timers = [];
  const connections = [];
  const presence = new DiscordPresence({
    startedAt: 500,
    retryMs: 20,
    connect: async () => {
      const next = results.shift();
      if (!next) return null;
      const sent = [];
      let onClose = () => {};
      const connection = {
        sent,
        closed: false,
        setActivity: (activity) => sent.push(activity),
        close: () => {
          connection.closed = true;
        },
        onClose: (handler) => {
          onClose = handler;
        },
        drop: () => onClose(),
      };
      connections.push(connection);
      return connection;
    },
    setTimer: (callback, ms) => {
      const timer = { callback, ms, unref() {} };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      timers.splice(timers.indexOf(timer), 1);
    },
  });
  return { presence, timers, connections };
}

const settle = () => new Promise(setImmediate);

test("the presence shows the menus, then the table, and clears when switched off", async () => {
  const { presence, connections, timers } = harness([true]);
  presence.setAtTable(false);
  assert.equal(connections.length, 0);
  presence.setEnabled(true);
  await settle();
  assert.equal(connections.length, 1);
  assert.deepEqual(connections[0].sent, [presenceActivity(false, 500)]);
  assert.equal(connections[0].sent[0].details, "In the menus");
  presence.setAtTable(true);
  assert.equal(connections[0].sent[1].details, "At the table");
  presence.setEnabled(false);
  assert.equal(connections[0].sent[2], null);
  assert.equal(connections[0].closed, true);
  assert.equal(timers.length, 0);
});

test("a Discord that is not running yet is looked for again, and so is one that went away", async () => {
  const { presence, connections, timers } = harness([null, true, true]);
  presence.setAtTable(true);
  presence.setEnabled(true);
  await settle();
  assert.equal(connections.length, 0);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 20);
  timers.shift().callback();
  await settle();
  assert.equal(connections.length, 1);
  assert.equal(connections[0].sent[0].details, "At the table");
  connections[0].drop();
  assert.equal(timers.length, 1);
  timers.shift().callback();
  await settle();
  assert.equal(connections.length, 2);
  presence.setEnabled(false);
  connections[1].drop();
  assert.equal(timers.length, 0);
});
