// Signing in, or following an invite to a server already signed in to, must
// leave the window to the app's own page, which then opens the server in its
// own screens (src/renderer/servers.ts). The main process used to lay the web
// view over that page after every sign-in: the page went hidden under it, got
// no more frames, and so never read a controller again on a Steam Deck.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { ServerStore } from "../dist/main/servers.js";

const nativeRequire = createRequire(import.meta.url);
const ORIGIN = "https://table.example";

function desktop(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-sign-in-"));
  const handles = new Map();
  const intervals = [];
  const views = [];
  const events = [];
  const grant = { token: "fresh", expiresAt: new Date(Date.now() + 86_400_000).toISOString(), username: "player" };
  const odmApi = {
    ...nativeRequire("../dist/main/odm-api.js"),
    probeServer: async (origin) => ({ origin, serverName: "The Table", instanceId: "world-1", version: "0.50.1", signupMode: "open", discord: true, deviceWorld: false, needsSetup: false }),
    loginForToken: async () => grant,
    registerAccount: async () => grant,
    whoAmI: async () => ({ username: "player", isAdmin: false }),
    sessionState: async () => "valid",
  };
  const ipcFile = fileURLToPath(new URL("../dist/main/ipc.js", import.meta.url));
  const ipcDir = path.dirname(ipcFile);
  const exported = {};
  vm.runInNewContext(fs.readFileSync(ipcFile, "utf8"), {
    exports: exported,
    module: { exports: exported },
    require: (id) => {
      if (id === "electron") {
        return {
          app: { on: () => {}, getPath: () => dir, getAppPath: () => dir, getVersion: () => "0.41.1", isPackaged: false },
          dialog: {},
          ipcMain: { handle: (channel, fn) => handles.set(channel, fn), on: () => {} },
          nativeTheme: { themeSource: "system" },
          Notification: { isSupported: () => false },
          shell: {},
        };
      }
      if (id === "./app-icon") return { appIconPath: () => "" };
      if (id === "./session-cookies") {
        return { applyPortalCookies: async () => {}, applySessionCookie: async () => {}, clearCaches: async () => {}, clearPartition: async () => {}, partitionFor: () => "persist:test" };
      }
      if (id === "./odm-api") return odmApi;
      return nativeRequire(id.startsWith(".") ? path.resolve(ipcDir, id) : id);
    },
    process,
    __dirname: ipcDir,
    __filename: ipcFile,
    Buffer,
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    setInterval: (...args) => {
      const timer = setInterval(...args);
      timer.unref();
      intervals.push(timer);
      return timer;
    },
    clearInterval,
  });
  const store = new ServerStore(path.join(dir, "servers.json"), { encrypt: (value) => `k:${value}`, decrypt: (value) => value.slice(2) });
  store.setDiscordPresence(false);
  const stub = { onStatus: () => {} };
  const ipc = exported.registerIpc({
    store,
    window: {
      dialogParent: () => null,
      isMainSender: () => true,
      isShellPage: () => true,
      viewOrigin: () => "",
      onWorldView: () => {},
      focus: () => {},
      showManager: () => {},
      browserLogin: async () => ({ token: grant.token, expiresAt: grant.expiresAt }),
      attachView: (origin, _partition, pathname) => views.push(origin + pathname),
      sendEvent: (event) => events.push(event),
    },
    local: { ...stub, status: () => ({ state: "unavailable", origin: "", hasAccount: false, serverVersion: "", firstRun: false }) },
    localAi: { ...stub, refresh: async () => null },
    tunnel: { ...stub, status: () => ({ state: "stopped", url: "", error: "" }) },
    updater: { ...stub, kind: "managed", lastFound: () => null },
  });
  t.after(async () => {
    for (const timer of intervals) clearInterval(timer);
    await ipc.shutdownNative();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const invoke = (channel, ...args) => Promise.resolve(handles.get(channel)({ sender: { id: 1 }, senderFrame: { parent: null, url: "file:///app/index.html" } }, ...args));
  return { store, ipc, views, events, invoke };
}

for (const [road, channel, input] of [
  ["a password", "servers:login", { username: "player", password: "a-long-password" }],
  ["a new account", "servers:register", { username: "player", password: "a-long-password" }],
  ["Discord", "servers:discord-login", {}],
]) {
  test(`signing in with ${road} lays no web view over the app's page`, async (t) => {
    const { store, views, invoke } = desktop(t);
    const result = await invoke(channel, { origin: ORIGIN, joinCode: "ABCD2345", ...input });
    assert.equal(result.ok, true);
    // The page opens this server next, at the table the code names.
    assert.equal(result.server.id, store.findByOrigin(ORIGIN).id);
    assert.deepEqual([...store.findByOrigin(ORIGIN).joinCodes], ["ABCD2345"]);
    assert.deepEqual(views, []);
  });
}

test("an invite to a server already signed in to is handed to the app's page", async (t) => {
  const { store, ipc, views, events, invoke } = desktop(t);
  await invoke("servers:login", { origin: ORIGIN, username: "player", password: "a-long-password" });
  await ipc.handleJoinLink({ origin: ORIGIN, code: "ABCD2345" });
  assert.deepEqual(views, []);
  const opened = events.filter((event) => event.kind === "open-server" || event.kind === "join-request");
  assert.deepEqual(opened.map((event) => ({ ...event })), [{ kind: "open-server", serverId: store.findByOrigin(ORIGIN).id, code: "ABCD2345" }]);
});
