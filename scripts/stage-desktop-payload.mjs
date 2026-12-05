// Stages the desktop payload for electron-builder: vendor/server (the
// output of scripts/bundle-server.mjs, with the native module rebuilt for
// this platform) becomes vendor/desktop, which electron-builder.yml ships
// as resources/server. Runs after `npm run build`, whose renderer bundle
// decides which art the payload can leave out.
//
// What changes on the way, and why (src/main/run-tree.ts undoes it when
// the app first copies the payload into user data):
//
//  - Every node_modules directory is renamed: electron-builder drops a
//    folder of that name anywhere under extraResources, and did so in every
//    release before this script existed, leaving the packaged server unable
//    to require next.
//  - The hashed-id alias links become a JSON list, so nothing depends on
//    what the packager or the installer makes of a symlink.
//  - The art the shell carries beside its game bundle is left out.
//  - sharp and its libvips builds go (UNUSED_MODULES below), and a
//    stand-in answers the one import that still names sharp (SHARP_STAND_IN).
//  - Before the module folders are renamed, the staged tree is asked to
//    load the embedding runtime the way the server will, so a payload that
//    cannot fails the build here (checkEmbeddingRuntime).
//  - Build leftovers inside the rebuilt SQLite module go (object files,
//    the SQLite sources, prebuilt downloads): only the binding and its
//    JavaScript run.
//  - A manifest of every file that stays (size and sha256) is written last
//    at the top of the payload, so the app can tell a run tree that lost a
//    file from one that is whole and rebuild it (src/main/payload-manifest.ts).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  dropLocalAssets,
  pruneNamedModuleDirs,
  pruneServerPayload,
  readLocalAssetManifest,
  walk,
} from "./prune-server-payload.mjs";

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const SQLITE_MODULE = path.join("node_modules", "better-sqlite3-multiple-ciphers");
const SQLITE_KEEP = new Set(["lib", "package.json", "LICENSE", "build"]);
const SQLITE_BINDING = path.join("build", "Release", "better_sqlite3.node");

async function runTreeLayout() {
  const built = path.join(repo, "dist", "main", "run-tree.js");
  if (!fs.existsSync(built)) throw new Error("dist/main/run-tree.js is missing: run npm run build first.");
  const { MODULES_DIR, ALIASES_FILE } = await import(pathToFileURL(built).href);
  const { writePayloadManifest } = await import(pathToFileURL(path.join(repo, "dist", "main", "payload-manifest.js")).href);
  return { MODULES_DIR, ALIASES_FILE, writePayloadManifest };
}

function isSymlink(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

// The alias links at the top of node_modules, as alias name to the real
// package (a relative link target such as "mediasoup"; "../@scope/pkg"
// style targets keep their scope).
export function collectModuleAliases(vendorDir) {
  const aliases = {};
  const modules = path.join(vendorDir, "node_modules");
  if (!fs.existsSync(modules)) return aliases;
  const visit = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = path.resolve(dir, fs.readlinkSync(full));
        aliases[prefix + entry.name] = path.relative(modules, target).split(path.sep).join("/");
      } else if (entry.isDirectory() && entry.name.startsWith("@")) {
        visit(full, `${entry.name}/`);
      }
    }
  };
  visit(modules, "");
  return aliases;
}

export function pruneSqliteBuild(dir) {
  const module = path.join(dir, SQLITE_MODULE);
  if (!fs.existsSync(module)) return 0;
  let removed = 0;
  for (const entry of fs.readdirSync(module)) {
    if (SQLITE_KEEP.has(entry)) continue;
    fs.rmSync(path.join(module, entry), { recursive: true, force: true });
    removed += 1;
  }
  const binding = path.join(module, SQLITE_BINDING);
  if (!fs.existsSync(binding)) throw new Error(`The SQLite binding is missing at ${binding}; was it rebuilt?`);
  const keep = fs.readFileSync(binding);
  fs.rmSync(path.join(module, "build"), { recursive: true, force: true });
  fs.mkdirSync(path.dirname(binding), { recursive: true });
  fs.writeFileSync(binding, keep);
  return removed + 1;
}

// Nothing in the apps puts sharp to work: Next's image optimizer would
// (/_next/image for next/image), and no page of the server uses next/image;
// the server's own picture work is @jsquash in a worker
// (src/lib/image-variants.ts). It was 28 MB on Linux, libvips and a
// WebAssembly build beside the native one, and 9 MB of WebAssembly on
// Windows and the Mac, so its packages go. The phone's payload has always
// gone without it (mobile/scripts/bundle-android-payload.mjs).
export const UNUSED_MODULES = ["@img", "sharp"];

// One import still names sharp: the Node build of @huggingface/transformers
// requires it as it loads (its src/utils/image.js, for the pipelines that
// read pictures), before the server gets to ask for the text embedder
// (campaign memory, src/lib/embeddings.ts) or for Whisper (built-in
// dictation, src/lib/stt-builtin.ts). With sharp pruned outright, 0.34.0 to
// 0.34.2 answered that require with MODULE_NOT_FOUND, the server took the
// runtime for absent for good, and campaign memory fell back to word search
// on every desktop (client issue #163). This stand-in takes sharp's place in
// the payload: it answers the import, offers the few utility calls Next's
// optimizer makes before its first picture, and throws a clear error if
// anything does ask it for one. It is written after UNUSED_MODULES are
// pruned, so it does not go with them.
export const SHARP_STAND_IN = {
  "package.json":
    JSON.stringify(
      {
        name: "sharp",
        version: "0.0.0-stand-in",
        description: "Answers sharp's import inside the desktop app; see scripts/stage-desktop-payload.mjs in the client repository.",
        main: "index.js",
        private: true,
      },
      null,
      2,
    ) + "\n",
  "index.js": `// Stands in for sharp inside the desktop app (scripts/stage-desktop-payload.mjs
// in the client repository). @huggingface/transformers requires sharp as it
// loads, for the pipelines that read pictures; the app runs none of those and
// ships no libvips. Anything that does ask for a picture gets a clear error.
"use strict";
const MESSAGE =
  "sharp is not bundled with the desktop app: no model it runs reads pictures, and the server does its own picture work with @jsquash.";
function sharp() {
  throw new Error(MESSAGE);
}
// What Next's image optimizer calls before its first picture
// (next/dist/server/image-optimizer/transform.js).
sharp.block = () => {};
sharp.unblock = () => {};
sharp.cache = () => {};
sharp.concurrency = () => 1;
sharp.standIn = MESSAGE;
module.exports = sharp;
`,
};

// Puts the stand-in at node_modules/sharp in `dir`, in place of whatever is
// there. Returns the payload-relative path it was written to.
export function writeSharpStandIn(dir) {
  const target = path.join(dir, "node_modules", "sharp");
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  for (const [name, text] of Object.entries(SHARP_STAND_IN)) fs.writeFileSync(path.join(target, name), text);
  return path.relative(dir, target).split(path.sep).join("/");
}

// Asks the staged tree, before its module folders are renamed, to load the
// embedding runtime the way the server does: a require of
// @huggingface/transformers from the payload's root, which pulls in
// onnxruntime-node's binding and sharp. The prune behind issue #163 would
// have failed here instead of in every desktop install. Only a tree staged
// for the machine running this can be loaded on it, and darwin/x64 has no
// onnxruntime binding to load at all (the server falls back to keyword
// search there), so those cases are reported as skipped rather than
// checked. Returns "checked" or "skipped: <why>"; throws when the runtime
// does not load.
export function checkEmbeddingRuntime(dir, platform = process.platform, arch = process.arch) {
  const transformers = path.join(dir, "node_modules", "@huggingface", "transformers");
  if (!fs.existsSync(transformers)) return "skipped: the payload carries no @huggingface/transformers";
  if (platform !== process.platform || arch !== process.arch) {
    return `skipped: staged for ${platform}/${arch} on ${process.platform}/${process.arch}`;
  }
  const binding = path.join(dir, "node_modules", "onnxruntime-node", "bin", "napi-v6", platform, arch);
  if (!fs.existsSync(binding)) return `skipped: onnxruntime-node has no ${platform}/${arch} binding`;
  const script = [
    `const { createRequire } = require("node:module");`,
    `createRequire(${JSON.stringify(path.join(dir, "server.js"))})("@huggingface/transformers");`,
    `console.log("embedding runtime loads");`,
  ].join("\n");
  const run = spawnSync(process.execPath, ["-e", script], {
    cwd: dir,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, HF_HUB_OFFLINE: "1" },
  });
  if (run.status !== 0 || !String(run.stdout).includes("embedding runtime loads")) {
    const why = String(run.stderr || run.error?.message || "").trim().split("\n").slice(0, 12).join("\n");
    throw new Error(`The staged payload cannot load the embedding runtime (@huggingface/transformers):\n${why}`);
  }
  return "checked";
}

// The OS/CPU pairs the release packages (.github/workflows/release.yml).
export const DESKTOP_TARGETS = ["linux/x64", "win32/x64", "darwin/arm64", "darwin/x64"];

// The server's standalone trace carries the embedding runtime's binding for
// the host it builds on only (linux/x64 on the release runner), all its Docker
// image needs, so the Windows and Mac apps had no binding to load and every
// embed failed there. This adds the binding of each other desktop target from
// the full install the payload was built from;
// pruneForeignBinaries then keeps the one each package can load. A target
// onnxruntime ships no build for (darwin/x64) stays without, and the server
// falls back to keyword search there. Returns the targets added, sorted.
export function addEmbeddingBindings(vendorDir, installModules) {
  const rel = path.join("onnxruntime-node", "bin", "napi-v6");
  const from = path.join(installModules, rel);
  if (!fs.existsSync(from)) throw new Error(`No onnxruntime-node bindings at ${from}.`);
  const added = [];
  for (const target of DESKTOP_TARGETS) {
    const source = path.join(from, ...target.split("/"));
    const dest = path.join(vendorDir, "node_modules", rel, ...target.split("/"));
    if (!fs.existsSync(source) || fs.existsSync(dest)) continue;
    fs.cpSync(source, dest, { recursive: true });
    added.push(target);
  }
  return added.sort();
}

// The payload is built once, on Linux, and packaged on every desktop
// platform; the binaries built for another OS or CPU cannot load where this
// package will run, so they stay out of it: the embedding runtime's
// bindings, and mediasoup's worker, a Linux x64 executable.
// Returns the payload-relative paths removed, sorted.
export function pruneForeignBinaries(dir, platform, arch) {
  const removed = [];
  const drop = (full) => {
    fs.rmSync(full, { recursive: true, force: true });
    removed.push(path.relative(dir, full).split(path.sep).join("/"));
  };
  const bindings = path.join(dir, "node_modules", "onnxruntime-node", "bin", "napi-v6");
  if (fs.existsSync(bindings)) {
    for (const os of fs.readdirSync(bindings)) {
      const osDir = path.join(bindings, os);
      if (!fs.statSync(osDir).isDirectory()) continue;
      if (os !== platform) {
        drop(osDir);
        continue;
      }
      for (const cpu of fs.readdirSync(osDir)) {
        if (cpu !== arch) drop(path.join(osDir, cpu));
      }
    }
  }
  const worker = path.join(dir, "node_modules", "mediasoup", "worker");
  if ((platform !== "linux" || arch !== "x64") && fs.existsSync(worker)) drop(worker);
  return removed.sort();
}

export function renameModuleDirs(root, modulesDir) {
  const found = [];
  walk(root, (full, entry) => {
    if (entry.isDirectory() && entry.name === "node_modules") found.push(full);
    return false;
  });
  // Deepest first, so a rename never invalidates a path still to be done.
  found.sort((a, b) => b.length - a.length);
  for (const dir of found) fs.renameSync(dir, path.join(path.dirname(dir), modulesDir));
  return found.length;
}

export async function stageDesktopPayload({
  vendorDir,
  rendererDir,
  outDir,
  platform = process.platform,
  arch = process.arch,
}) {
  if (!fs.existsSync(path.join(vendorDir, "odm-payload.json"))) {
    throw new Error(`No server payload at ${vendorDir}; run npm run bundle-server first.`);
  }
  const manifest = readLocalAssetManifest(rendererDir);
  if (!manifest) throw new Error(`No renderer bundle at ${rendererDir}; run npm run build first.`);
  const { MODULES_DIR, ALIASES_FILE, writePayloadManifest } = await runTreeLayout();
  const aliases = collectModuleAliases(vendorDir);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.cpSync(vendorDir, outDir, { recursive: true, filter: (src) => !isSymlink(src) });
  const report = {
    dropped: pruneServerPayload(outDir),
    sqlite: pruneSqliteBuild(outDir),
    unused: pruneNamedModuleDirs(outDir, UNUSED_MODULES),
    standIn: writeSharpStandIn(outDir),
    foreign: pruneForeignBinaries(outDir, platform, arch),
    localAssets: dropLocalAssets(outDir, manifest),
    runtime: checkEmbeddingRuntime(outDir, platform, arch),
    modules: renameModuleDirs(outDir, MODULES_DIR),
    aliases: Object.keys(aliases).length,
  };
  fs.writeFileSync(path.join(outDir, ALIASES_FILE), JSON.stringify(aliases, null, 2) + "\n");
  report.manifest = Object.keys((await writePayloadManifest(outDir)).files).length;
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = await stageDesktopPayload({
    vendorDir: path.join(repo, "vendor", "server"),
    rendererDir: path.join(repo, "dist", "renderer"),
    outDir: path.join(repo, "vendor", "desktop"),
  });
  console.log(`Dropped from the payload: ${report.dropped.join(", ") || "nothing"}`);
  console.log(`Unused packages left out: ${report.unused.join(", ") || "none"}; sharp's import answered by the stand-in at ${report.standIn}`);
  console.log(`Embedding runtime: ${report.runtime}`);
  console.log(`Binaries for other platforms left out: ${report.foreign.join(", ") || "none"}`);
  console.log(
    `Left out ${report.localAssets} art files the shell carries, ${report.sqlite} SQLite build entries; ` +
      `${report.modules} module folders renamed, ${report.aliases} aliases recorded, ${report.manifest} files in the manifest`,
  );
  console.log("Desktop payload staged at vendor/desktop");
}
