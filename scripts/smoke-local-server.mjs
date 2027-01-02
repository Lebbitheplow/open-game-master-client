// Boots the bundled server payload exactly the way the packaged app does
// (Electron binary in Node mode) against a throwaway database, and checks
// health, the providers probe, account creation and bearer login, then that
// the trimmed payload still holds what its pages ask for: every page in every
// language, the files those pages name, and the pictures, fonts and sounds
// the server's own code names. No GUI.
//
//   node scripts/smoke-local-server.mjs [payload folder] [--phone]
//
// --phone runs it as the Android app does: this script's own Node, with
// Node's built-in SQLite. Point it at a tree stageAndroidPayload laid out.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const phone = process.argv.includes("--phone");
const given = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
const vendorDir = given ? path.resolve(given) : path.join(repo, "vendor", "server");
const runtime = phone ? process.execPath : createRequire(import.meta.url)("electron");

if (!fs.existsSync(path.join(vendorDir, "server.js"))) {
  console.error(`No payload at ${vendorDir}. Run: npm run bundle-server`);
  process.exit(1);
}

const port = await new Promise((resolve) => {
  const probe = net.createServer();
  probe.listen({ host: "127.0.0.1", port: 0 }, () => {
    const chosen = probe.address().port;
    probe.close(() => resolve(chosen));
  });
});
const origin = `http://127.0.0.1:${port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-smoke-"));

const child = spawn(runtime, [path.join(vendorDir, "server.js")], {
  cwd: vendorDir,
  env: {
    ...process.env,
    ...(phone ? { ODM_SQLITE_DRIVER: "node", ODM_DEVICE_WORLD: "1" } : { ELECTRON_RUN_AS_NODE: "1" }),
    NODE_ENV: "production",
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    SQLITE_DB_PATH: path.join(dataDir, "smoke.sqlite"),
    DB_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  },
  stdio: ["ignore", "pipe", "inherit"],
});

// The first account on a server somebody runs takes the one-time setup
// code the server prints at boot (src/lib/setup-code.ts), so the log is
// read as it goes by and the code picked out of it.
let log = "";
child.stdout.on("data", (chunk) => {
  log += chunk.toString();
  process.stdout.write(chunk);
});
const setupCode = () => log.match(/\b([A-Z0-9]{4}-){3}[A-Z0-9]{4}\b/)?.[0];

function fail(message) {
  console.error(`FAIL: ${message}`);
  child.kill("SIGKILL");
  process.exit(1);
}

try {
  const deadline = Date.now() + 90_000;
  let healthy = false;
  while (Date.now() < deadline && !healthy) {
    if (child.exitCode !== null) fail(`server exited early with code ${child.exitCode}`);
    try {
      const res = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(2000) });
      healthy = res.ok;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  if (!healthy) fail("server never became healthy");
  console.log("ok: /api/health");

  const providers = await (await fetch(`${origin}/api/auth/providers`)).json();
  if (providers.password !== true) fail("providers probe looks wrong");
  console.log(`ok: providers (server ${providers.version}, signupMode ${providers.signupMode})`);

  const register = await fetch(`${origin}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "smoketester", password: "smoke-pass-123", setupCode: setupCode() }),
  });
  if (register.status !== 201) fail(`register returned ${register.status} (setup code ${setupCode() ? "read from the log" : "not found in the log"})`);
  console.log("ok: first account created (admin, with the setup code from the log)");

  const token = await fetch(`${origin}/api/auth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "smoketester", password: "smoke-pass-123" }),
  });
  const grant = await token.json();
  if (!token.ok || !grant.token) fail(`token mint returned ${token.status}`);
  console.log("ok: bearer token minted");

  const me = await fetch(`${origin}/api/auth/me`, {
    headers: { authorization: `Bearer ${grant.token}` },
  });
  if (!me.ok) fail(`bearer auth check returned ${me.status}`);
  console.log("ok: bearer auth accepted");

  // The payload ships without the sound library (scripts/
  // prune-server-payload.mjs); the server must report an empty one, not
  // fail, and name the pack an admin can install.
  const ambience = await fetch(`${origin}/api/ambience`, { headers: { authorization: `Bearer ${grant.token}` } });
  if (!ambience.ok) fail(`ambience probe returned ${ambience.status}`);
  const library = await ambience.json();
  if (Object.keys(library.tracks ?? {}).length) fail("the payload still carries sound library tracks");
  const pack = await fetch(`${origin}/api/admin/ambience`, { headers: { authorization: `Bearer ${grant.token}` } });
  if (!pack.ok) fail(`sound pack status returned ${pack.status}`);
  const packStatus = await pack.json();
  if (!/^https:\/\/.+ambience-pack\.zip$/.test(packStatus.packUrl ?? "")) fail(`sound pack URL looks wrong: ${packStatus.packUrl}`);
  console.log(`ok: sound library absent, pack offered at ${packStatus.packUrl}`);

  // Every page, read as the signed-in player, in every language the server
  // speaks. A language whose catalog the prune lost reads as English. Some
  // pages are only the loading sign until the browser draws them, which
  // leaves nothing here to compare.
  const pages = ["/", "/characters", "/characters/new", "/settings", "/workshop", "/rulebook", "/reference", "/friends", "/sanctuary", "/admin", "/licenses", "/privacy", "/terms"];
  const named = new Set();
  const english = new Map();
  const read = async (page, language) => {
    const res = await fetch(origin + page, {
      headers: { authorization: `Bearer ${grant.token}`, cookie: `odm_locale=${language}` },
    });
    if (!res.ok) fail(`${page} in ${language} returned ${res.status}`);
    const html = await res.text();
    if (!new RegExp(`<html[^>]* lang="${language}`).test(html)) fail(`${page} in ${language} says it is in another language`);
    for (const [, url] of html.matchAll(/(?:src|href)="(\/(?:_next|assets)\/[^"?]+)/g)) named.add(url);
    return html.replace(/<(script|style)[\s\S]*?<\/\1>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  };
  for (const page of pages) english.set(page, await read(page, "en"));
  for (const language of ["de", "fr", "es", "zh", "tr", "ru"]) {
    const texts = await Promise.all(pages.map((page) => read(page, language)));
    const same = pages.filter((page, index) => english.get(page).length > 100 && texts[index] === english.get(page));
    if (same.length) fail(`${same.join(", ")} in ${language} reads as English`);
  }
  console.log(`ok: ${pages.length} pages in seven languages`);

  // The browser's own chunks name the rest: each later chunk, and each
  // picture or font that is a whole path in the code. The phone's tree has
  // its pictures in the app instead, so there only the chunks are asked for.
  const text = (dir) =>
    fs.readdirSync(dir, { recursive: true }).filter((name) => name.endsWith(".js")).map((name) => fs.readFileSync(path.join(dir, name), "utf8"));
  for (const code of text(path.join(vendorDir, ".next", "static"))) {
    for (const [, url] of code.matchAll(/"(static\/chunks\/[^"]+\.(?:js|css))"/g)) named.add(`/_next/${url}`);
    for (const [, url] of code.matchAll(/["'`](\/assets\/[\w./-]+\.(?:webp|png|svg|woff2|ttf|json))["'`]/g)) named.add(url);
  }
  const wanted = [...named].filter((url) => !phone || url.startsWith("/_next/"));
  const missing = [];
  for (let at = 0; at < wanted.length; at += 40) {
    await Promise.all(wanted.slice(at, at + 40).map(async (url) => {
      const res = await fetch(origin + url);
      const bytes = (await res.arrayBuffer()).byteLength;
      if (!res.ok || !bytes) missing.push(`${url} (${res.status})`);
    }));
  }
  if (missing.length) fail(`named and not there: ${missing.join(", ")}`);
  console.log(`ok: ${wanted.length} files the pages and their code name`);

  console.log("SMOKE PASS");
} finally {
  child.kill("SIGTERM");
  setTimeout(() => child.kill("SIGKILL"), 5000).unref();
  await new Promise((resolve) => child.once("exit", resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
}
