// The Android half of sign-in-native.test.mjs: signing in, or following an
// invite to a server already signed in to, leaves the host to the app's own
// page. The bridge used to open it through the phone's own server, which
// answered out of its own database: a player who had just signed in to a
// host met the phone's world instead. Where the phone's server still serves a
// host (portal mode), its cookies have to be signed.
import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ORIGIN = "https://table.example";
const LOCAL = "http://127.0.0.1:3210";

// The real bridge, with every native plugin taken from globalThis.native.
const bundled = build({
  entryPoints: [path.join(repo, "mobile/src/bridge.ts")],
  bundle: true,
  write: false,
  format: "iife",
  target: "es2022",
  logLevel: "silent",
  plugins: [
    {
      name: "native-stubs",
      setup(b) {
        b.onResolve({ filter: /^@(capacitor|capacitor-community|capgo)\// }, (args) => ({ path: args.path, namespace: "native" }));
        b.onLoad({ filter: /.*/, namespace: "native" }, () => ({ contents: "module.exports = globalThis.native;", loader: "js" }));
      },
    },
  ],
}).then((result) => result.outputFiles[0].text);

// A plugin whose unnamed methods answer nothing.
function plugin(methods = {}) {
  return new Proxy(methods, { get: (target, key) => (key in target ? target[key] : key === "then" ? undefined : async () => undefined) });
}

async function phone({ signs = true } = {}) {
  const prefs = new Map();
  const jar = new Map();
  const webViews = [];
  const events = [];
  const starts = [];
  let closes = 0;
  const world = { available: true, state: "stopped", origin: "", lanOrigin: "", firstRun: true, serverVersion: "0.54.1", error: "", ownWorld: false };
  const answers = {
    "/api/auth/providers": { password: true, discord: false, signupMode: "open", serverName: "The Table", version: "0.54.1", instanceId: "world-1", deviceWorld: false },
    "/api/auth/token": { token: "a-fresh-session-token", expiresAt: new Date(Date.now() + 86_400_000).toISOString(), user: { username: "player" } },
    "/api/auth/me": { user: { username: "player" } },
  };
  const LocalWorld = plugin({
    status: async () => ({ ...world }),
    start: async (options) => {
      starts.push({ ...options });
      Object.assign(world, { state: "running", origin: LOCAL });
      return { ...world };
    },
    ...(signs
      ? { portalSignature: async ({ origin, token }) => ({ signature: `signed(${origin},${token})` }) }
      : { portalSignature: undefined }),
  });
  const native = {
    registerPlugin: (name) => (name === "LocalWorld" ? LocalWorld : plugin({ available: async () => ({ available: false }), status: async () => ({ available: false }) })),
    Capacitor: { isNativePlatform: () => false, convertFileSrc: (value) => value },
    CapacitorHttp: plugin({
      request: async ({ url, method }) => {
        const { pathname } = new URL(url);
        if (pathname === "/api/auth/register") return { status: 201, data: {} };
        return answers[pathname] ? { status: 200, data: answers[pathname] } : { status: 404, data: null, method };
      },
    }),
    CapacitorCookies: plugin({
      setCookie: async ({ url, key, value }) => void jar.set(`${url} ${key}`, value),
      deleteCookie: async ({ url, key }) => void jar.delete(`${url} ${key}`),
      getCookies: async ({ url }) => Object.fromEntries([...jar].filter(([key]) => key.startsWith(`${url} `)).map(([key, value]) => [key.split(" ")[1], value])),
    }),
    Preferences: plugin({
      get: async ({ key }) => ({ value: prefs.get(key) ?? null }),
      set: async ({ key, value }) => void prefs.set(key, value),
      remove: async ({ key }) => void prefs.delete(key),
    }),
    InAppBrowser: plugin({
      openWebView: async ({ url }) => void webViews.push(url),
      close: async () => void closes++,
    }),
    App: plugin({ addListener: async () => ({ remove: async () => {} }), getInfo: async () => ({ version: "0.45.1" }) }),
    BleClient: plugin(),
    CapacitorBarcodeScanner: plugin(),
    CapacitorBarcodeScannerTypeHint: {},
    Directory: {},
    Filesystem: plugin({ readdir: async () => ({ files: [] }) }),
    LocalNotifications: plugin(),
    Share: plugin(),
    ToolBarType: {},
    BackgroundColor: {},
  };
  const timers = { setTimeout: (...args) => setTimeout(...args).unref(), setInterval: (...args) => setInterval(...args).unref(), clearTimeout, clearInterval };
  const location = new URL("https://localhost/");
  const window = { addEventListener: () => {}, location, ...timers };
  vm.runInNewContext(await bundled, {
    native,
    window,
    location,
    document: { addEventListener: () => {}, querySelector: () => null, documentElement: { dataset: {} }, visibilityState: "visible" },
    navigator: { userAgent: "test", language: "en" },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetch: async () => ({ ok: false, status: 404, text: async () => "", json: async () => null }),
    HTMLAnchorElement: class { click() {} },
    EventTarget, Event, CustomEvent, DOMException, Blob, File, Response, crypto, URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, btoa, atob, console, queueMicrotask,
    ...timers,
  });
  window.odm.onEvent((event) => events.push(event));
  const signIn = () => window.odm.login({ origin: ORIGIN, username: "player", password: "a-long-password" });
  const invites = () => events.filter((event) => event.kind === "open-server" || event.kind === "join-request").map((event) => ({ ...event }));
  return { odm: window.odm, webViews, events, starts, jar, signIn, invites, closes: () => closes };
}

test("signing in, or making an account, opens no web view and leaves the phone's world asleep", async () => {
  for (const road of ["login", "register"]) {
    const { odm, webViews, starts } = await phone();
    const result = await odm[road]({ origin: ORIGIN, username: "player", password: "a-long-password", joinCode: "ABCD2345" });
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(webViews, []);
    assert.deepEqual(starts, []);
    // What the page opens the host with.
    assert.deepEqual({ ...(await odm.hostSession(result.server.id)) }, { origin: ORIGIN, token: "a-fresh-session-token" });
  }
});

test("an invite to a server already signed in to is handed to the app's page", async () => {
  const { odm, webViews, starts, signIn, invites } = await phone();
  const { server } = await signIn();
  await odm.openInviteLink(`${ORIGIN}/join/ABCD2345`);
  assert.deepEqual(invites(), [{ kind: "open-server", serverId: server.id, code: "ABCD2345" }]);
  assert.deepEqual(webViews, []);
  assert.deepEqual(starts, []);
});

test("an invite closes a game web view that covers the page", async () => {
  const { odm, webViews, signIn, invites, closes } = await phone();
  const { server } = await signIn();
  assert.equal((await odm.connect(server.id)).ok, true);
  assert.equal(webViews.length, 1);
  await odm.openInviteLink(`${ORIGIN}/join/ABCD2345`);
  assert.equal(closes(), 1);
  assert.equal(invites().length, 1);
});

test("a host opened through the phone's server carries signed cookies, and is not the player's own world", async () => {
  const { odm, webViews, starts, jar, signIn } = await phone();
  const { server } = await signIn();
  await odm.connect(server.id, undefined, "/characters");
  assert.deepEqual(webViews, [`${LOCAL}/characters`]);
  assert.deepEqual(starts, [{ own: false }]);
  assert.equal(jar.get(`${LOCAL} odm_portal_origin`), ORIGIN);
  assert.equal(jar.get(`${LOCAL} odm_portal_token`), "a-fresh-session-token");
  assert.equal(jar.get(`${LOCAL} odm_portal_sig`), `signed(${ORIGIN},a-fresh-session-token)`);
});

test("a phone that cannot sign opens the host's own pages, and wakes nothing", async () => {
  const { odm, webViews, starts, signIn } = await phone({ signs: false });
  const { server } = await signIn();
  await odm.connect(server.id, undefined, "/characters");
  assert.deepEqual(webViews, [`${ORIGIN}/characters`]);
  assert.deepEqual(starts, []);
});
