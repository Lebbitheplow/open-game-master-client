// The Google Play upload (scripts/play-submit.mjs) against a stand-in for
// the Play Developer API: the order of its calls, what it sends, what it
// leaves alone and what it never prints.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, URLSearchParams } from "node:url";
import { assertion, credentials, notesFrom, packageNameOf, submitToPlay, versionCodeOf } from "../scripts/play-submit.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = "com.example.app";
const APP = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PKG}`;
const UPLOAD = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${PKG}`;
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const EMAIL = "uploader@project.iam.gserviceaccount.com";

// Play as the script meets it. world: the track's releases, the bundles
// Play holds, the version code an upload reports, and how commits answer.
function play(world = {}) {
  const calls = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  let commits = 0;
  async function fetch(url, init = {}) {
    const method = init.method ?? "GET";
    calls.push({ method, url, body: init.body, headers: init.headers ?? {} });
    if (url === "https://oauth2.googleapis.com/token") {
      if (world.refuseSignIn) return json({ error: "invalid_grant", error_description: `bad key ${privateKey}` }, 400);
      return json({ access_token: "TOKEN" });
    }
    assert.equal(init.headers.Authorization, "Bearer TOKEN", `${method} ${url} carries the token`);
    if (url === `${APP}/edits` && method === "POST") return json({ id: "e1" });
    if (url === `${APP}/edits/e1` && method === "DELETE") return new Response(null, { status: 204 });
    if (url === `${APP}/edits/e1/tracks/production` && method === "GET") {
      if (!world.releases) return json({ error: { code: 404, message: "Track not found" } }, 404);
      return json({ track: "production", releases: world.releases });
    }
    if (url === `${APP}/edits/e1/tracks/production` && method === "PUT") return json(JSON.parse(init.body));
    if (url === `${APP}/edits/e1/bundles`) return json({ bundles: world.bundles ?? [] });
    if (url.startsWith(`${UPLOAD}/edits/e1/bundles?`)) return json({ versionCode: world.uploadedCode ?? 3502, sha256: "x" });
    if (url.startsWith(`${APP}/edits/e1:commit`)) {
      commits += 1;
      if (world.needsHandReview && !url.includes("changesNotSentForReview=true")) {
        return json({ error: { code: 400, message: "Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true." } }, 400);
      }
      return json({ id: "e1" });
    }
    return json({ error: { code: 404, message: `${method} ${url}` } }, 404);
  }
  return { fetch, calls, commits: () => commits, did: () => calls.map((call) => `${call.method} ${call.url.replace(APP, "app").replace(UPLOAD, "upload").split("?")[0]}`) };
}

function submit(stand, version = "0.35.2", more = {}) {
  const lines = [];
  const warnings = [];
  const promise = submitToPlay({
    file: `/nowhere/open-game-master-client-${version}.aab`,
    version,
    notes: "A summary.",
    packageName: PKG,
    clientEmail: EMAIL,
    privateKey,
    fetch: stand.fetch,
    log: (line) => lines.push(line),
    warn: (line) => warnings.push(line),
    sleep: async () => {},
    readBundle: async () => Buffer.from("the bundle bytes"),
    ...more,
  });
  return { promise, lines, warnings };
}

test("the version code is the one build.gradle derives", () => {
  assert.equal(versionCodeOf("0.35.2"), 3502);
  assert.equal(versionCodeOf("1.2.3"), 10203);
  assert.throws(() => versionCodeOf("0.100.0"), /under 100/);
  assert.throws(() => versionCodeOf("v0.35.2"), /not a version/);
  const gradle = fs.readFileSync(path.join(root, "mobile/android/app/build.gradle"), "utf8");
  assert.match(gradle, /major\s*\*\s*10000\s*\+\s*minor\s*\*\s*100\s*\+\s*patch/, "build.gradle still derives the code this way");
  assert.equal(packageNameOf(gradle), "com.opendungeonmaster.app");
});

test("What's new is the notes' first paragraph as plain text, within Play's 500", () => {
  const body = "v0.34.2: A stable release with **a picker** and [a fix](https://x.example).\n\n## In the apps\n- more";
  assert.equal(notesFrom(body), "v0.34.2: A stable release with a picker and a fix.");
  assert.equal(notesFrom("## Only headings\n\n"), "");
  const long = notesFrom(`${"word ".repeat(200)}end`);
  assert.ok(long.length <= 500, `${long.length} characters`);
  assert.match(long, /word\.\.\.$/);
});

test("credentials come from the whole key file, and a missing one is named", () => {
  assert.deepEqual(credentials({}).missing, ["PLAY_SERVICE_ACCOUNT_JSON"]);
  assert.throws(() => credentials({ PLAY_SERVICE_ACCOUNT_JSON: "not json" }), /not JSON/);
  assert.throws(() => credentials({ PLAY_SERVICE_ACCOUNT_JSON: "{}" }), /no client_email/);
  const found = credentials({ PLAY_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: EMAIL, private_key: privateKey }), PLAY_TRACK: " internal " });
  assert.equal(found.clientEmail, EMAIL);
  assert.equal(found.track, "internal");
  assert.equal(credentials({ PLAY_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: EMAIL, private_key: privateKey }) }).track, "production");
});

test("the sign-in assertion is signed by the service account's key for Play's scope", () => {
  const jwt = assertion({ clientEmail: EMAIL, privateKey, tokenUri: "https://oauth2.googleapis.com/token", now: 1_000_000 });
  const [header, claims, signature] = jwt.split(".");
  assert.ok(crypto.createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature, "base64url")));
  const said = JSON.parse(Buffer.from(claims, "base64url").toString());
  assert.deepEqual(said, { iss: EMAIL, scope: "https://www.googleapis.com/auth/androidpublisher", aud: "https://oauth2.googleapis.com/token", iat: 1000, exp: 4600 });
});

test("a new version is uploaded, put on production alone and committed for review", async () => {
  const stand = play({ releases: [{ status: "completed", versionCodes: ["3401"] }] });
  const { promise, lines } = submit(stand);
  assert.deepEqual(await promise, { sent: true, versionCode: 3502, review: true });
  assert.deepEqual(stand.did(), [
    "POST https://oauth2.googleapis.com/token",
    "POST app/edits",
    "GET app/edits/e1/tracks/production",
    "GET app/edits/e1/bundles",
    "POST upload/edits/e1/bundles",
    "PUT app/edits/e1/tracks/production",
    "POST app/edits/e1:commit",
  ]);
  const upload = stand.calls.find((call) => call.url.startsWith(UPLOAD));
  assert.match(upload.url, /uploadType=media/);
  assert.equal(upload.headers["Content-Type"], "application/octet-stream");
  assert.equal(String(upload.body), "the bundle bytes");
  const put = JSON.parse(stand.calls.find((call) => call.method === "PUT").body);
  assert.deepEqual(put, {
    track: "production",
    releases: [{ name: "3502 (0.35.2)", versionCodes: ["3502"], status: "completed", releaseNotes: [{ language: "en-US", text: "A summary." }] }],
  });
  const signIn = new URLSearchParams(stand.calls[0].body);
  assert.equal(signIn.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  assert.ok(lines.some((line) => /with Google for review/.test(line)));
});

test("a first release on a track nothing was released on goes out", async () => {
  const stand = play({});
  assert.equal((await submit(stand).promise).sent, true);
});

test("a version code the track already carries is left alone and the edit let go", async () => {
  const stand = play({ releases: [{ status: "completed", versionCodes: ["3502"] }] });
  const { promise, lines } = submit(stand);
  assert.deepEqual(await promise, { sent: false, versionCode: 3502, reason: "on-track", status: "completed" });
  assert.deepEqual(stand.did().slice(-1), ["DELETE app/edits/e1"]);
  assert.equal(stand.commits(), 0);
  assert.ok(lines.some((line) => /nothing to send/.test(line)));
});

test("a draft made by hand with this version code is replaced, not taken for a release", async () => {
  const stand = play({ releases: [{ status: "draft", versionCodes: ["3502"] }], bundles: [{ versionCode: 3502 }] });
  assert.equal((await submit(stand).promise).sent, true);
  assert.ok(!stand.did().some((call) => call.startsWith("POST upload")), "Play holds the bundle already");
});

test("a bundle Play already holds goes on the track without a second upload", async () => {
  const stand = play({ releases: [{ status: "completed", versionCodes: ["3401"] }], bundles: [{ versionCode: 3502 }] });
  const { promise } = submit(stand);
  assert.equal((await promise).sent, true);
  assert.ok(!stand.did().some((call) => call.startsWith("POST upload")));
  assert.ok(stand.did().includes("PUT app/edits/e1/tracks/production"));
});

test("a version below the track's newest is refused before any upload", async () => {
  const stand = play({ releases: [{ status: "completed", versionCodes: ["3600"] }] });
  await assert.rejects(submit(stand).promise, /has version code 3600, and a release may only go up/);
  assert.ok(!stand.did().some((call) => call.startsWith("POST upload") || call.startsWith("PUT")));
  assert.deepEqual(stand.did().slice(-1), ["DELETE app/edits/e1"]);
});

test("a bundle whose own version code is not the tag's is not released", async () => {
  const stand = play({ releases: [], uploadedCode: 3501 });
  await assert.rejects(submit(stand).promise, /carries version code 3501, and 0.35.2 is 3502/);
  assert.ok(!stand.did().some((call) => call.startsWith("PUT")));
  assert.equal(stand.commits(), 0);
});

test("when Play will not send for review on its own, it is committed and the run says what is left", async () => {
  const stand = play({ releases: [], needsHandReview: true });
  const { promise, warnings } = submit(stand);
  assert.deepEqual(await promise, { sent: true, versionCode: 3502, review: false });
  assert.equal(stand.commits(), 2);
  assert.match(stand.calls.at(-1).url, /:commit\?changesNotSentForReview=true$/);
  assert.match(warnings.join("\n"), /Send for review/);
  assert.ok(!stand.did().includes("DELETE app/edits/e1"), "a committed edit is not deleted");
});

test("a refused sign-in never prints the key", async () => {
  const stand = play({ refuseSignIn: true });
  await assert.rejects(submit(stand).promise, (error) => {
    assert.match(error.message, /signing in to Google Play: Google answered 400/);
    assert.ok(!error.message.includes("PRIVATE KEY"), "the key is hidden");
    return true;
  });
});

test("without the key the command line says the bundle was not sent and passes", async () => {
  const { execFileSync } = await import("node:child_process");
  const dir = fs.mkdtempSync(path.join(root, "tests", ".play-submit-"));
  try {
    const file = path.join(dir, "b.aab");
    fs.writeFileSync(file, "x");
    const env = { ...process.env };
    delete env.PLAY_SERVICE_ACCOUNT_JSON;
    const out = execFileSync(process.execPath, [path.join(root, "scripts/play-submit.mjs"), file, "0.35.2"], { env, encoding: "utf8" });
    assert.match(out, /::warning::no PLAY_SERVICE_ACCOUNT_JSON; the app bundle was not sent to Google Play/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
