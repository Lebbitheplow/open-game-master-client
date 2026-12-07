// Sends an Android app bundle to a Google Play track (production unless
// told otherwise) over the Google Play Developer API
// (androidpublisher v3), the way a release made by hand in Play Console
// does: open an edit, upload the bundle, set the track to a release of that
// one version code, commit. Google's review then runs on Play's side and
// its result shows in Play Console as it does for an upload made by hand.
//
// A version code the track already carries is left alone, so a second run
// of the same tag sends nothing, and a bundle Play already holds (uploaded
// by hand, or to a testing track first) is put on the track without a
// second upload, since Play refuses a version code twice. A version code
// below the track's newest is refused before anything is uploaded.
//
// When the app's changes cannot go to review on their own (managed
// publishing on, or listing changes waiting in Play Console), Play refuses
// the commit; it is then committed without sending for review and the run
// warns that "Send for review" in Play Console's Publishing overview is
// still to do.
//
// It needs PLAY_SERVICE_ACCOUNT_JSON, the JSON key of a Google Cloud
// service account invited in Play Console (.github/workflows/play-submit.yml
// says how). Without it it says the bundle was not sent and exits clean, as
// the snap and Microsoft Store uploads do. Neither the key nor the token is
// ever printed.
//
// Run: node scripts/play-submit.mjs <bundle.aab> <version x.y.z> [release notes file]
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, URLSearchParams } from "node:url";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const UPLOAD_API = "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications";
// Play's limit for "What's new", per language.
const NOTES_LIMIT = 500;
const here = path.dirname(fileURLToPath(import.meta.url));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// mobile/android/app/build.gradle derives the version code this way, so a
// tag names the code its bundle carries.
export function versionCodeOf(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version).trim());
  if (!match) throw new Error(`${version} is not a version x.y.z`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (minor > 99 || patch > 99) throw new Error(`${version}: minor and patch must stay under 100`);
  return major * 10000 + minor * 100 + patch;
}

// The package name Play knows the app by, from the app's own build file.
export function packageNameOf(gradle) {
  const name = /\bapplicationId\s+["']([\w.]+)["']/.exec(gradle)?.[1];
  if (!name) throw new Error("mobile/android/app/build.gradle names no applicationId");
  return name;
}

// The first paragraph of a GitHub release's notes as plain text, cut to
// what Play takes on a word boundary. A release body is markdown that opens
// with a one-paragraph summary; the sections under it are for GitHub.
export function notesFrom(body, limit = NOTES_LIMIT) {
  const paragraph = String(body ?? "")
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .find((part) => part && !part.startsWith("#"));
  if (!paragraph) return "";
  const text = paragraph
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 3);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).replace(/[\s,;:.]+$/, "")}...`;
}

export function credentials(env) {
  const raw = (env.PLAY_SERVICE_ACCOUNT_JSON ?? "").trim();
  if (!raw) return { missing: ["PLAY_SERVICE_ACCOUNT_JSON"] };
  let key;
  try {
    key = JSON.parse(raw);
  } catch {
    throw new Error("PLAY_SERVICE_ACCOUNT_JSON is not JSON: it must be the service account's whole key file");
  }
  if (!key.client_email || !key.private_key) {
    throw new Error("PLAY_SERVICE_ACCOUNT_JSON holds no client_email or private_key: it must be a service account key file");
  }
  return {
    missing: [],
    clientEmail: key.client_email,
    privateKey: key.private_key,
    tokenUri: key.token_uri || TOKEN_URL,
    track: (env.PLAY_TRACK ?? "").trim() || "production",
  };
}

// A signed assertion the service account trades for an access token
// (Google's OAuth 2.0 flow for server to server applications).
export function assertion({ clientEmail, privateKey, tokenUri, now = Date.now() }) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const issued = Math.floor(now / 1000);
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iss: clientEmail,
    scope: SCOPE,
    aud: tokenUri,
    iat: issued,
    exp: issued + 3600,
  })}`;
  const signature = crypto.createSign("RSA-SHA256").update(unsigned).sign(privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

const codesIn = (release) => (release?.versionCodes ?? []).map(Number);

export async function submitToPlay({
  file,
  version,
  notes = "",
  packageName,
  clientEmail,
  privateKey,
  tokenUri = TOKEN_URL,
  track = "production",
  fetch: send = globalThis.fetch,
  log = console.log,
  warn = (line) => console.log(`::warning::${line}`),
  sleep = wait,
  readBundle = (bundle) => fs.promises.readFile(bundle),
}) {
  const versionCode = versionCodeOf(version);
  let token = "";
  // The key as written and as a JSON answer would quote it, and any key
  // block at all.
  const hide = (text) =>
    [privateKey, JSON.stringify(privateKey ?? "").slice(1, -1), token]
      .filter(Boolean)
      .reduce((said, secret) => said.split(secret).join("***"), text)
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "***");

  // A read that fails on the way is asked again; what uploads, changes or
  // commits is sent once, since a second send is a second act.
  async function ask(what, url, init = {}, { again = false } = {}) {
    for (let attempt = 1; ; attempt += 1) {
      const last = !again || attempt === 4;
      let response;
      try {
        response = await send(url, init);
      } catch (error) {
        if (last) throw new Error(`${what}: ${hide(String(error?.message ?? error))}`, { cause: error });
        await sleep(attempt * 5_000);
        continue;
      }
      if (response.ok) return response;
      if (last || (response.status < 500 && response.status !== 429)) {
        const said = hide(await response.text().catch(() => "")).slice(0, 800);
        const error = new Error(`${what}: Google answered ${response.status}${said ? `: ${said}` : ""}`);
        error.said = said;
        throw error;
      }
      await sleep(attempt * 5_000);
    }
  }

  log(`The bundle is ${path.basename(file)}, ${version} (version code ${versionCode}), for ${packageName} on ${track}.`);

  const signedIn = await ask(
    "signing in to Google Play",
    tokenUri,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: assertion({ clientEmail, privateKey, tokenUri }),
      }).toString(),
    },
    { again: true },
  );
  token = (await signedIn.json()).access_token ?? "";
  if (!token) throw new Error("signing in to Google Play: the answer held no access token");

  const app = `${API}/${encodeURIComponent(packageName)}`;
  const api = async (what, method, url, body, options) => {
    const response = await ask(
      what,
      url,
      {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      options,
    );
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  };
  const read = (what, url) => api(what, "GET", url, undefined, { again: true });

  const edit = await api("opening an edit", "POST", `${app}/edits`);
  if (!edit.id) throw new Error("opening an edit: the answer held no edit id");
  const at = `${app}/edits/${encodeURIComponent(edit.id)}`;
  let committed = false;
  // An edit left open holds nothing back, but one that is let go says so.
  const letGo = async () => {
    if (committed) return;
    await api("closing the edit", "DELETE", at).catch((error) => log(`The edit was left open: ${error.message}`));
  };

  try {
    const current = await read(`reading the ${track} track`, `${at}/tracks/${encodeURIComponent(track)}`).catch((error) => {
      // A track nothing was ever released on answers 404.
      if (/answered 404/.test(error.message)) return { releases: [] };
      throw error;
    });
    const releases = current.releases ?? [];
    // A draft holding it (one started by hand) is not out yet, so it is
    // replaced by the release below.
    const holding = releases.find((release) => release.status !== "draft" && codesIn(release).includes(versionCode));
    if (holding) {
      log(`The ${track} track already has version code ${versionCode} (${holding.status}): nothing to send.`);
      await letGo();
      return { sent: false, versionCode, reason: "on-track", status: holding.status };
    }
    const newest = Math.max(0, ...releases.filter((release) => release.status !== "draft").flatMap(codesIn));
    if (newest > versionCode) {
      throw new Error(`the ${track} track has version code ${newest}, and a release may only go up: ${version} (${versionCode}) was not sent`);
    }

    const { bundles = [] } = await read("listing the bundles Play holds", `${at}/bundles`);
    if (bundles.some((bundle) => Number(bundle.versionCode) === versionCode)) {
      log(`Play already holds version code ${versionCode}; it goes on the track without a second upload.`);
    } else {
      const bytes = await readBundle(file);
      log(`Uploading ${(bytes.length / 1024 / 1024).toFixed(1)} MB.`);
      // ackBundleInstallationWarning: a bundle this size draws Play's
      // install size warning, which the upload must acknowledge.
      const response = await ask(
        "uploading the bundle",
        `${UPLOAD_API}/${encodeURIComponent(packageName)}/edits/${encodeURIComponent(edit.id)}/bundles?uploadType=media&ackBundleInstallationWarning=true`,
        { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" }, body: bytes },
      );
      const uploaded = await response.json();
      if (Number(uploaded.versionCode) !== versionCode) {
        throw new Error(`${path.basename(file)} carries version code ${uploaded.versionCode}, and ${version} is ${versionCode}: nothing was released`);
      }
    }

    const release = {
      // Named the way releases made by hand in Play Console are: "3402 (0.34.2)".
      name: `${versionCode} (${version})`,
      versionCodes: [String(versionCode)],
      status: "completed",
      ...(notes ? { releaseNotes: [{ language: "en-US", text: notes }] } : {}),
    };
    // The track is set to this release alone: an older release, a staged
    // rollout or a draft on it gives way, as when a release is made by hand.
    await api(`putting ${version} on the ${track} track`, "PUT", `${at}/tracks/${encodeURIComponent(track)}`, { track, releases: [release] });

    try {
      await api("committing the edit", "POST", `${at}:commit`);
      committed = true;
      log(`${version} (version code ${versionCode}) is on the ${track} track and with Google for review.`);
      return { sent: true, versionCode, review: true };
    } catch (error) {
      if (!/changesNotSentForReview/.test(error.said ?? "")) throw error;
    }
    await api("committing the edit without sending it for review", "POST", `${at}:commit?changesNotSentForReview=true`);
    committed = true;
    warn(
      `${version} (version code ${versionCode}) is on the ${track} track, but Play would not send it for review on its own: ` +
        "press Send for review in Play Console's Publishing overview",
    );
    return { sent: true, versionCode, review: false };
  } catch (error) {
    await letGo();
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, version, notesFile] = process.argv.slice(2);
  if (!file || !fs.existsSync(file) || !version) {
    console.error("Run: node scripts/play-submit.mjs <bundle.aab> <version x.y.z> [release notes file]");
    process.exit(2);
  }
  try {
    const { missing, ...known } = credentials(process.env);
    if (missing.length) {
      console.log(`::warning::no ${missing.join(", ")}; the app bundle was not sent to Google Play`);
      process.exit(0);
    }
    const gradle = fs.readFileSync(path.join(here, "..", "mobile", "android", "app", "build.gradle"), "utf8");
    const notes = notesFile && fs.existsSync(notesFile) ? notesFrom(fs.readFileSync(notesFile, "utf8")) : "";
    await submitToPlay({ file, version, notes, packageName: packageNameOf(gradle), ...known });
  } catch (error) {
    console.error(`::error::${error?.message ?? error}`);
    process.exit(1);
  }
}
