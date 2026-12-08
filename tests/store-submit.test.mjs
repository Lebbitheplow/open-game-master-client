// The Microsoft Store submission (scripts/store-submit.mjs) against a
// stand-in for Partner Center and its upload store: the order of its calls,
// what it sends, what it leaves alone and what it never prints.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { URLSearchParams } from "node:url";
import { compareVersions, credentials, identityOf, submitToStore } from "../scripts/store-submit.mjs";

const APP = "https://manage.devcenter.microsoft.com/v1.0/my/applications/9TESTPRODUCT";
const UPLOAD = "https://store.blob.example/drop/sub.zip?sv=2020&sig=SIGNED%2Bvalue";
const SECRET = "the-client-secret";
const manifest = (version) => `<Package><Identity Name="lebbi.OpenGameMaster" Publisher="CN=X" Version="${version}" ProcessorArchitecture="x64" /></Package>`;
const listedPackage = (version, extra = {}) => ({ fileName: `old-${version}.appx`, fileStatus: "Uploaded", id: "1", version, ...extra });

// Partner Center as the script meets it. world: the listed submission's
// packages, a pending submission if there is one, and the statuses a
// committed submission reports in turn.
function partnerCenter(world) {
  const calls = [];
  const blocks = new Map();
  let blockList = "";
  const statuses = [...(world.statuses ?? ["CommitStarted", "PreProcessing"])];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  async function fetch(url, init = {}) {
    const method = init.method ?? "GET";
    calls.push({ method, url, body: init.body, headers: init.headers ?? {} });
    if (url.startsWith("https://login.microsoftonline.com/")) {
      if (world.refuseSignIn) return json({ error: "invalid_client", error_description: `bad secret ${SECRET}` }, 401);
      return json({ access_token: "TOKEN" });
    }
    if (url.startsWith("https://store.blob.example/")) {
      const query = new URL(url).searchParams;
      if (query.get("comp") === "block") blocks.set(query.get("blockid"), Buffer.from(init.body));
      else blockList = String(init.body);
      return new Response(null, { status: 201 });
    }
    assert.equal(init.headers.Authorization, "Bearer TOKEN", `${method} ${url} carries the token`);
    if (url === APP) {
      return json({
        id: "9TESTPRODUCT",
        primaryName: "Open Game Master",
        lastPublishedApplicationSubmission: { id: "listed" },
        ...(world.pending ? { pendingApplicationSubmission: { id: "pending" } } : {}),
      });
    }
    if (url === `${APP}/submissions/listed`) return json({ id: "listed", status: "Published", applicationPackages: world.listed });
    if (url === `${APP}/submissions/pending` && method === "GET") return json({ id: "pending", ...world.pending });
    if (url === `${APP}/submissions/pending` && method === "DELETE") return new Response(null, { status: 204 });
    if (url === `${APP}/submissions` && method === "POST") {
      return json({ id: "new", status: "PendingCommit", fileUploadUrl: UPLOAD, listings: { "en-us": { baseListing: { title: "Open Game Master" } } }, applicationPackages: world.listed }, 201);
    }
    if (url === `${APP}/submissions/new` && method === "PUT") return json(JSON.parse(init.body));
    if (url === `${APP}/submissions/new/commit`) return json({ status: "CommitStarted" }, 202);
    if (url === `${APP}/submissions/new/status`) {
      const status = statuses.length > 1 ? statuses.shift() : statuses[0];
      return json({ status, statusDetails: world.details ?? { errors: [], warnings: [] } });
    }
    return json({ code: "NotFound", message: `${method} ${url}` }, 404);
  }
  return { fetch, calls, blocks, blockList: () => blockList, did: () => calls.map((call) => `${call.method} ${call.url.split("?")[0].replace(APP, "app")}`) };
}

function submit(center, version, more = {}) {
  const lines = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "store-submit-test-"));
  const promise = submitToStore({
    file: path.join(dir, `open-game-master-client-${version}-store.appx`),
    tenantId: "tenant",
    clientId: "client",
    clientSecret: SECRET,
    productId: "9TESTPRODUCT",
    fetch: center.fetch,
    log: (line) => lines.push(line),
    sleep: async () => {},
    manifestOf: () => manifest(`${version}.0`),
    // Ten bytes in blocks of four: three parts, the last one short.
    zip: () => {
      const archive = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "store-submit-zip-")), "packages.zip");
      fs.writeFileSync(archive, "0123456789");
      return archive;
    },
    blockSize: 4,
    ...more,
  });
  return { promise, lines };
}

test("versions compare as four numbers", () => {
  assert.equal(compareVersions("0.36.0.0", "0.35.9.0"), 1);
  assert.equal(compareVersions("0.9.0.0", "0.10.0.0"), -1);
  assert.equal(compareVersions("0.36.0", "0.36.0.0"), 0);
  assert.deepEqual(identityOf(manifest("0.36.0.0")), { name: "lebbi.OpenGameMaster", version: "0.36.0.0" });
});

test("a new version replaces the listed package: sign in, clone, name, upload in parts, commit, wait", async () => {
  const center = partnerCenter({ listed: [listedPackage("0.35.0.0")] });
  const { promise, lines } = submit(center, "0.36.0");
  assert.deepEqual(await promise, { sent: true, version: "0.36.0.0", id: "new", status: "PreProcessing" });
  assert.deepEqual(center.did(), [
    "POST https://login.microsoftonline.com/tenant/oauth2/token",
    "GET app",
    "GET app/submissions/listed",
    "POST app/submissions",
    "PUT app/submissions/new",
    "PUT https://store.blob.example/drop/sub.zip",
    "PUT https://store.blob.example/drop/sub.zip",
    "PUT https://store.blob.example/drop/sub.zip",
    "PUT https://store.blob.example/drop/sub.zip",
    "POST app/submissions/new/commit",
    "GET app/submissions/new/status",
    "GET app/submissions/new/status",
  ]);
  const signIn = new URLSearchParams(center.calls[0].body);
  assert.equal(signIn.get("grant_type"), "client_credentials");
  assert.equal(signIn.get("resource"), "https://manage.devcenter.microsoft.com");
  assert.equal(signIn.get("client_secret"), SECRET);

  // The clone goes back whole, its listing untouched, with the listed
  // package marked to go and this one named to come.
  const named = JSON.parse(center.calls.find((call) => call.method === "PUT" && call.url === `${APP}/submissions/new`).body);
  assert.equal(named.listings["en-us"].baseListing.title, "Open Game Master");
  assert.deepEqual(named.applicationPackages, [
    listedPackage("0.35.0.0", { fileStatus: "PendingDelete" }),
    { fileName: "open-game-master-client-0.36.0-store.appx", fileStatus: "PendingUpload", minimumDirectXVersion: "None", minimumSystemRam: "None" },
  ]);

  // The parts, in order, are the archive, and each keeps the address's signature.
  const ids = [...center.blockList().matchAll(/<Latest>([^<]+)<\/Latest>/g)].map((match) => match[1]);
  assert.equal(ids.length, 3);
  assert.equal(Buffer.concat(ids.map((id) => center.blocks.get(id))).toString(), "0123456789");
  for (const call of center.calls.filter((entry) => entry.url.startsWith("https://store.blob.example/"))) {
    assert.ok(call.url.startsWith(`${UPLOAD}&comp=`), "the signed address is passed on as it came");
  }

  // Nothing printed holds the secret, the token or the upload signature.
  const printed = lines.join("\n");
  assert.match(printed, /Submission new of 0\.36\.0\.0 is with the Store \(PreProcessing\)/);
  for (const hidden of [SECRET, "TOKEN", "SIGNED", "store.blob.example"]) assert.ok(!printed.includes(hidden), `the log holds no ${hidden}`);
});

test("a draft left pending is replaced", async () => {
  const center = partnerCenter({ listed: [listedPackage("0.35.0.0")], pending: { status: "CertificationFailed", applicationPackages: [listedPackage("0.36.0.0")] } });
  const { promise } = submit(center, "0.36.0");
  assert.equal((await promise).sent, true);
  const did = center.did();
  assert.ok(did.indexOf("DELETE app/submissions/pending") > 0);
  assert.ok(did.indexOf("DELETE app/submissions/pending") < did.indexOf("POST app/submissions"));
});

test("a version the Store lists, or has in certification, is not sent again", async () => {
  const listed = partnerCenter({ listed: [listedPackage("0.36.0.0")] });
  assert.deepEqual(await submit(listed, "0.36.0").promise, { sent: false, version: "0.36.0.0", reason: "listed" });
  assert.ok(!listed.did().some((call) => /^(POST app|DELETE|PUT)/.test(call)), "nothing was created, removed or uploaded");

  const flying = partnerCenter({ listed: [listedPackage("0.35.0.0")], pending: { status: "Certification", applicationPackages: [listedPackage("0.35.0.0", { fileStatus: "PendingDelete" }), listedPackage("0.36.0.0")] } });
  assert.deepEqual(await submit(flying, "0.36.0").promise, { sent: false, version: "0.36.0.0", reason: "pending", status: "Certification" });
  assert.ok(!flying.did().some((call) => /^(POST app|DELETE|PUT)/.test(call)), "the submission in certification is left alone");
});

test("a newer version in certification replaces the older one there", async () => {
  const center = partnerCenter({ listed: [listedPackage("0.35.0.0")], pending: { status: "Certification", applicationPackages: [listedPackage("0.36.0.0")] } });
  assert.equal((await submit(center, "0.36.1").promise).sent, true);
  assert.ok(center.did().includes("DELETE app/submissions/pending"));
});

test("a version below the listed one is refused before anything is created", async () => {
  const center = partnerCenter({ listed: [listedPackage("0.36.0.0")] });
  await assert.rejects(submit(center, "0.35.0").promise, /the Store lists 0\.36\.0\.0.*0\.35\.0\.0 was not sent/);
  assert.ok(!center.did().some((call) => /^(POST app|DELETE|PUT)/.test(call)));
});

test("a package that is not the version asked for is refused before signing in", async () => {
  const center = partnerCenter({ listed: [listedPackage("0.35.0.0")] });
  await assert.rejects(submit(center, "0.36.0", { expectVersion: "0.36.1" }).promise, /is lebbi\.OpenGameMaster 0\.36\.0\.0, and 0\.36\.1 was asked for/);
  assert.deepEqual(center.calls, []);
});

test("a commit Partner Center refuses fails with its reasons", async () => {
  const center = partnerCenter({
    listed: [listedPackage("0.35.0.0")],
    statuses: ["CommitStarted", "CommitFailed"],
    details: { errors: [{ code: "InvalidState", details: "The package could not be read." }], warnings: [] },
  });
  await assert.rejects(submit(center, "0.36.0").promise, /did not take submission new \(CommitFailed\): InvalidState: The package could not be read\./);
});

test("a refused sign-in says so without the secret", async () => {
  const center = partnerCenter({ listed: [], refuseSignIn: true });
  await assert.rejects(submit(center, "0.36.0").promise, (error) => {
    assert.match(error.message, /signing in to Partner Center: Microsoft answered 401/);
    assert.ok(!error.message.includes(SECRET));
    return true;
  });
});

test("the credentials come from the environment, and the missing ones are named", () => {
  assert.deepEqual(credentials({ MS_STORE_TENANT_ID: " t ", MS_STORE_CLIENT_ID: "c", MS_STORE_CLIENT_SECRET: "s", MS_STORE_PRODUCT_ID: "9X" }), {
    tenantId: "t",
    clientId: "c",
    clientSecret: "s",
    productId: "9X",
    missing: [],
  });
  assert.deepEqual(credentials({ MS_STORE_CLIENT_ID: "c" }).missing, ["MS_STORE_TENANT_ID", "MS_STORE_CLIENT_SECRET", "MS_STORE_PRODUCT_ID"]);
});
