// Sends a Microsoft Store package to Partner Center as the next submission
// of the app listed there, over the Store submission API
// (manage.devcenter.microsoft.com), and waits until Partner Center has taken
// it. Certification then runs on the Store's side, hours to days, and its
// result arrives by mail as it does for a submission made by hand.
//
// What it does: signs in as the Entra application Partner Center knows,
// reads what the Store lists, replaces any submission still pending with a
// new one cloned from the listed one (its listing, price and age rating come
// along untouched), swaps the listed package for this one, uploads it and
// commits. A version the Store already lists, or already has in
// certification, is left alone, so a second run of the same tag sends
// nothing. A version below the listed one is refused here, before anything
// is created.
//
// It needs MS_STORE_TENANT_ID, MS_STORE_CLIENT_ID, MS_STORE_CLIENT_SECRET
// and MS_STORE_PRODUCT_ID (.github/workflows/store-submit.yml says where
// each comes from). Without them it says the package was not sent and exits
// clean, as the snap upload does without its credentials. Neither the
// secret, the token nor the upload address is ever printed.
//
// A submission this creates must not be edited by hand in Partner Center
// before it is through: Microsoft's API then refuses to commit it.
//
// Run: node scripts/store-submit.mjs <package.appx> [expected version x.y.z]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, URLSearchParams } from "node:url";

const LOGIN = "https://login.microsoftonline.com";
const RESOURCE = "https://manage.devcenter.microsoft.com";
const APPLICATIONS = `${RESOURCE}/v1.0/my/applications`;
// The size every version of the blob service takes as one block.
const BLOCK_SIZE = 4 * 1024 * 1024;
// Committed and on its way through the Store: not a draft to throw away
// when it already carries this package.
const IN_FLIGHT = new Set(["CommitStarted", "PreProcessing", "Certification", "Release", "PendingPublication", "Publishing"]);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Store package versions are four numbers, a.b.c.d.
export function compareVersions(a, b) {
  const [left, right] = [a, b].map((version) => String(version).split(".").map(Number));
  for (let part = 0; part < 4; part += 1) {
    const difference = (left[part] ?? 0) - (right[part] ?? 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

// The name and version a package was built with, from its own manifest.
export function identityOf(manifest) {
  const identity = /<Identity\b[^>]*>/.exec(manifest)?.[0] ?? "";
  const attribute = (name) => new RegExp(`\\b${name}="([^"]*)"`).exec(identity)?.[1] ?? "";
  return { name: attribute("Name"), version: attribute("Version") };
}

// A package is a zip with its manifest at the top.
function readManifest(file) {
  return execFileSync("unzip", ["-p", file, "AppxManifest.xml"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

// Partner Center takes one zip holding every file a submission names. The
// package is compressed already, so it is stored as it is.
function zipPackage(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "store-submit-"));
  const zip = path.join(dir, "packages.zip");
  execFileSync("zip", ["-0", "-j", "-q", zip, file]);
  return zip;
}

export function credentials(env) {
  const found = {
    tenantId: (env.MS_STORE_TENANT_ID ?? "").trim(),
    clientId: (env.MS_STORE_CLIENT_ID ?? "").trim(),
    clientSecret: (env.MS_STORE_CLIENT_SECRET ?? "").trim(),
    productId: (env.MS_STORE_PRODUCT_ID ?? "").trim(),
  };
  const missing = Object.entries({
    MS_STORE_TENANT_ID: found.tenantId,
    MS_STORE_CLIENT_ID: found.clientId,
    MS_STORE_CLIENT_SECRET: found.clientSecret,
    MS_STORE_PRODUCT_ID: found.productId,
  })
    .filter(([, value]) => !value)
    .map(([name]) => name);
  return { ...found, missing };
}

export async function submitToStore({
  file,
  expectVersion = "",
  tenantId,
  clientId,
  clientSecret,
  productId,
  fetch: send = globalThis.fetch,
  log = console.log,
  sleep = wait,
  manifestOf = readManifest,
  zip = zipPackage,
  blockSize = BLOCK_SIZE,
  pollMs = 30_000,
  commitTimeoutMs = 45 * 60_000,
}) {
  // A read or a block that fails on the way is asked again; what creates,
  // commits or deletes is sent once, since a second send is a second act.
  async function ask(what, url, init = {}, { again = false } = {}) {
    for (let attempt = 1; ; attempt += 1) {
      const last = !again || attempt === 4;
      let response;
      try {
        response = await send(url, init);
      } catch (error) {
        if (last) throw new Error(`${what}: ${error?.message ?? error}`, { cause: error });
        await sleep(attempt * 5_000);
        continue;
      }
      if (response.ok) return response;
      if (last || (response.status < 500 && response.status !== 429)) {
        const said = (await response.text().catch(() => "")).split(clientSecret).join("***").slice(0, 800);
        throw new Error(`${what}: Microsoft answered ${response.status}${said ? `: ${said}` : ""}`);
      }
      await sleep(attempt * 5_000);
    }
  }

  const { name, version } = identityOf(manifestOf(file));
  if (!/^\d+(\.\d+){3}$/.test(version)) throw new Error(`${path.basename(file)} names no package version in its manifest`);
  if (expectVersion && compareVersions(version, expectVersion) !== 0) {
    throw new Error(`${path.basename(file)} is ${name} ${version}, and ${expectVersion} was asked for`);
  }
  log(`The package is ${name} ${version}.`);

  const signedIn = await ask(
    "signing in to Partner Center",
    `${LOGIN}/${encodeURIComponent(tenantId)}/oauth2/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: clientSecret,
        resource: RESOURCE,
      }).toString(),
    },
    { again: true },
  );
  const token = (await signedIn.json()).access_token;
  if (!token) throw new Error("signing in to Partner Center: the answer held no access token");

  const app = `${APPLICATIONS}/${encodeURIComponent(productId)}`;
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
  const versionsIn = (submission) =>
    (submission?.applicationPackages ?? [])
      .filter((entry) => entry.fileStatus !== "PendingDelete" && entry.version)
      .map((entry) => entry.version);

  const listed = await read("reading the app from Partner Center", app);
  log(`Partner Center knows it as ${listed.primaryName ?? productId}.`);

  const published = listed.lastPublishedApplicationSubmission?.id
    ? await read("reading the listed submission", `${app}/submissions/${listed.lastPublishedApplicationSubmission.id}`)
    : null;
  const listedVersions = versionsIn(published);
  if (listedVersions.some((other) => compareVersions(other, version) === 0)) {
    log(`The Store already lists ${version}: nothing to send.`);
    return { sent: false, version, reason: "listed" };
  }
  const newer = listedVersions.find((other) => compareVersions(other, version) > 0);
  if (newer) throw new Error(`the Store lists ${newer}, and a submission may only go up: ${version} was not sent`);

  const pendingId = listed.pendingApplicationSubmission?.id;
  if (pendingId) {
    const pending = await read("reading the pending submission", `${app}/submissions/${pendingId}`);
    if (IN_FLIGHT.has(pending.status) && versionsIn(pending).some((other) => compareVersions(other, version) === 0)) {
      log(`The Store already has ${version}, in ${pending.status}: nothing to send.`);
      return { sent: false, version, reason: "pending", status: pending.status };
    }
    log(`Replacing the pending submission (${pending.status}${versionsIn(pending).length ? `, ${versionsIn(pending).join(", ")}` : ""}).`);
    await api("removing the pending submission", "DELETE", `${app}/submissions/${pendingId}`);
  }

  const submission = await api("creating the submission", "POST", `${app}/submissions`);
  if (!submission.id || !submission.fileUploadUrl) throw new Error("creating the submission: the answer held no id or upload address");
  const fileName = path.basename(file);
  submission.applicationPackages = [
    ...(submission.applicationPackages ?? []).map((entry) => ({ ...entry, fileStatus: "PendingDelete" })),
    { fileName, fileStatus: "PendingUpload", minimumDirectXVersion: "None", minimumSystemRam: "None" },
  ];
  await api("naming the package in the submission", "PUT", `${app}/submissions/${submission.id}`, submission);

  // The upload address is a signed one: anybody holding it may write there,
  // so it is used and never shown.
  const archive = zip(file);
  const upload = (query) => `${submission.fileUploadUrl}${submission.fileUploadUrl.includes("?") ? "&" : "?"}${query}`;
  const handle = await fs.promises.open(archive, "r");
  const blocks = [];
  try {
    const { size } = await handle.stat();
    log(`Uploading ${(size / 1024 / 1024).toFixed(1)} MB.`);
    for (let offset = 0; offset < size; offset += blockSize) {
      const chunk = Buffer.alloc(Math.min(blockSize, size - offset));
      await handle.read(chunk, 0, chunk.length, offset);
      const id = Buffer.from(String(blocks.length).padStart(6, "0")).toString("base64");
      await ask(`uploading part ${blocks.length + 1}`, upload(`comp=block&blockid=${encodeURIComponent(id)}`), { method: "PUT", body: chunk }, { again: true });
      blocks.push(id);
    }
  } finally {
    await handle.close();
    fs.rmSync(path.dirname(archive), { recursive: true, force: true });
  }
  await ask(
    "finishing the upload",
    upload("comp=blocklist"),
    {
      method: "PUT",
      headers: { "Content-Type": "application/xml", "x-ms-blob-content-type": "application/zip" },
      body: `<?xml version="1.0" encoding="utf-8"?><BlockList>${blocks.map((id) => `<Latest>${id}</Latest>`).join("")}</BlockList>`,
    },
    { again: true },
  );

  await api("committing the submission", "POST", `${app}/submissions/${submission.id}/commit`);
  const deadline = Date.now() + commitTimeoutMs;
  let state = { status: "CommitStarted" };
  while (state.status === "CommitStarted") {
    if (Date.now() > deadline) throw new Error(`Partner Center was still taking submission ${submission.id} in after ${Math.round(commitTimeoutMs / 60_000)} minutes`);
    await sleep(pollMs);
    state = await read("reading the submission's status", `${app}/submissions/${submission.id}/status`);
  }
  const notes = (list) => (list ?? []).map((entry) => `${entry.code}: ${entry.details}`).join("; ");
  const warnings = notes(state.statusDetails?.warnings);
  if (warnings) log(`Partner Center warns: ${warnings}`);
  if (/Failed$|^Canceled$/.test(state.status)) {
    throw new Error(`Partner Center did not take submission ${submission.id} (${state.status}): ${notes(state.statusDetails?.errors) || "it gave no reason"}`);
  }
  log(`Submission ${submission.id} of ${version} is with the Store (${state.status}).`);
  return { sent: true, version, id: submission.id, status: state.status };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, expectVersion = ""] = process.argv.slice(2);
  if (!file || !fs.existsSync(file)) {
    console.error("Run: node scripts/store-submit.mjs <package.appx> [expected version x.y.z]");
    process.exit(2);
  }
  const { missing, ...known } = credentials(process.env);
  if (missing.length) {
    console.log(`::warning::no ${missing.join(", ")}; the Store package was not sent to Partner Center`);
    process.exit(0);
  }
  try {
    await submitToStore({ file, expectVersion, ...known });
  } catch (error) {
    console.error(`::error::${error?.message ?? error}`);
    process.exit(1);
  }
}
