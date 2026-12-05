// The staging step between vendor/server and electron-builder: what it
// renames, records, drops and keeps, on a small stand-in for the payload.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ALIASES_FILE, MODULES_DIR } from "../dist/main/run-tree.js";
import { serverDir as findServerDir } from "../scripts/server-dir.mjs";
import {
  addEmbeddingBindings,
  checkEmbeddingRuntime,
  collectModuleAliases,
  pruneSqliteBuild,
  SHARP_STAND_IN,
  stageDesktopPayload,
  writeSharpStandIn,
} from "../scripts/stage-desktop-payload.mjs";

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function stage(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    const target = path.join(root, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
}

function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(path.relative(root, full).split(path.sep).join("/"));
    }
  };
  walk(root);
  return out.sort();
}

const SQLITE = "node_modules/better-sqlite3-multiple-ciphers";

function manifestLists(outDir, file) {
  return file in JSON.parse(fs.readFileSync(path.join(outDir, "odm-payload-manifest.json"), "utf8")).files;
}

function fakeVendor(dir) {
  stage(dir, {
    "server.js": "x",
    "package.json": "{}",
    "odm-payload.json": JSON.stringify({ serverVersion: "1.0.0", builtAt: "now" }),
    "LICENSE": "MIT",
    "docs/plan.md": "dropped by the prune",
    ".next/server/app/page.js": "x",
    ".next/server/app/page.js.nft.json": "{}",
    "node_modules/next/package.json": "{}",
    "node_modules/next/node_modules/@img/sharp-libvips-linux-x64/lib/libvips.so": "x",
    "node_modules/next/node_modules/@img/sharp-libvips-linuxmusl-x64/lib/libvips.so": "x",
    "node_modules/@img/sharp-linux-x64/lib/sharp.node": "x",
    "node_modules/@img/sharp-linuxmusl-x64/lib/sharp.node": "x",
    "node_modules/@img/colour/index.js": "x",
    "node_modules/@img/sharp-wasm32/lib/sharp-wasm32.node.wasm": "x",
    "node_modules/sharp/lib/index.js": "x",
    "node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1": "x",
    "node_modules/onnxruntime-node/bin/napi-v6/linux/arm64/libonnxruntime.so.1": "x",
    "node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.dylib": "x",
    "node_modules/mediasoup/worker/out/Release/mediasoup-worker": "x",
    "node_modules/mediasoup/package.json": "{}",
    "node_modules/@scope/pkg/package.json": "{}",
    [`${SQLITE}/package.json`]: "{}",
    [`${SQLITE}/LICENSE`]: "MIT",
    [`${SQLITE}/lib/index.js`]: "x",
    [`${SQLITE}/build/Release/better_sqlite3.node`]: "binding",
    [`${SQLITE}/build/Release/obj/x.o`]: "object",
    [`${SQLITE}/build/Release/test_extension.node`]: "test",
    [`${SQLITE}/build/Makefile`]: "make",
    [`${SQLITE}/deps/sqlite3/sqlite3.c`]: "source",
    [`${SQLITE}/src/better_sqlite3.cpp`]: "source",
    [`${SQLITE}/bin/linux-x64-140/better_sqlite3.node`]: "prebuilt",
    "public/assets/tiles/floor/grass.webp": "grass",
    "public/assets/ambience/rain.mp3": "rain",
    "public/icon-512.png": "png",
  });
  fs.symlinkSync("mediasoup", path.join(dir, "node_modules/mediasoup-f2b066850faeed90"), "junction");
  fs.symlinkSync("pkg", path.join(dir, "node_modules/@scope/pkg-0123456789abcdef"), "junction");
}

test("the payload is staged in the shape electron-builder packages whole", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-stage-"));
  const vendorDir = path.join(dir, "server");
  const rendererDir = path.join(dir, "renderer");
  const outDir = path.join(dir, "desktop");
  fakeVendor(vendorDir);
  stage(rendererDir, { "game/public/manifest.json": JSON.stringify({ "/assets/tiles/floor/": ["grass.webp"] }) });
  try {
    const report = await stageDesktopPayload({ vendorDir, rendererDir, outDir, platform: "linux", arch: "x64" });
    assert.deepEqual(listFiles(outDir), [
      ".next/server/app/page.js",
      "LICENSE",
      `${MODULES_DIR}/@scope/pkg/package.json`,
      `${MODULES_DIR}/better-sqlite3-multiple-ciphers/LICENSE`,
      `${MODULES_DIR}/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node`,
      `${MODULES_DIR}/better-sqlite3-multiple-ciphers/lib/index.js`,
      `${MODULES_DIR}/better-sqlite3-multiple-ciphers/package.json`,
      `${MODULES_DIR}/mediasoup/package.json`,
      `${MODULES_DIR}/mediasoup/worker/out/Release/mediasoup-worker`,
      `${MODULES_DIR}/next/package.json`,
      `${MODULES_DIR}/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1`,
      `${MODULES_DIR}/sharp/index.js`,
      `${MODULES_DIR}/sharp/package.json`,
      ALIASES_FILE,
      "odm-payload-manifest.json",
      "odm-payload.json",
      "package.json",
      "public/assets/ambience/rain.mp3",
      "public/icon-512.png",
      "server.js",
    ]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, ALIASES_FILE), "utf8")), {
      "mediasoup-f2b066850faeed90": "mediasoup",
      "@scope/pkg-0123456789abcdef": "@scope/pkg",
    });
    assert.deepEqual(report.unused, ["node_modules/@img", "node_modules/next/node_modules/@img", "node_modules/sharp"]);
    assert.equal(report.standIn, "node_modules/sharp");
    assert.equal(fs.readFileSync(path.join(outDir, MODULES_DIR, "sharp", "index.js"), "utf8"), SHARP_STAND_IN["index.js"]);
    assert.ok(manifestLists(outDir, `${MODULES_DIR}/sharp/index.js`), "the stand-in is part of the payload the app repairs");
    assert.equal(report.runtime, "skipped: the payload carries no @huggingface/transformers");
    assert.deepEqual(report.foreign, [
      "node_modules/onnxruntime-node/bin/napi-v6/darwin",
      "node_modules/onnxruntime-node/bin/napi-v6/linux/arm64",
    ]);
    assert.equal(report.localAssets, 1);
    assert.equal(report.modules, 2);
    assert.equal(report.aliases, 2);
    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "odm-payload-manifest.json"), "utf8"));
    assert.equal(manifest.version, 1);
    assert.equal(report.manifest, Object.keys(manifest.files).length);
    assert.ok(manifest.files[`${MODULES_DIR}/next/package.json`], "listed as staged, module folders renamed");
    assert.ok(manifest.files["server.js"].sha256.length === 64);
    assert.ok(!("odm-payload.json" in manifest.files) && !("odm-payload-manifest.json" in manifest.files), "the marker and the manifest list nothing of themselves");
    assert.ok(report.dropped.includes("docs"));
    assert.equal(fs.readFileSync(path.join(outDir, MODULES_DIR, "better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node"), "utf8"), "binding");
    // vendor/server is left as it was: the smoke scripts and a dev run use it.
    assert.ok(fs.existsSync(path.join(vendorDir, "node_modules/next/package.json")));
    assert.ok(fs.existsSync(path.join(vendorDir, "docs/plan.md")));
    assert.ok(fs.lstatSync(path.join(vendorDir, "node_modules/mediasoup-f2b066850faeed90")).isSymbolicLink());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("staging refuses to run before the renderer bundle exists", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-stage-"));
  const vendorDir = path.join(dir, "server");
  fakeVendor(vendorDir);
  try {
    await assert.rejects(
      stageDesktopPayload({ vendorDir, rendererDir: path.join(dir, "renderer"), outDir: path.join(dir, "desktop") }),
      /npm run build/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing SQLite binding is an error, not a silently broken app", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-stage-"));
  stage(dir, { [`${SQLITE}/package.json`]: "{}", [`${SQLITE}/build/Makefile`]: "x" });
  try {
    assert.throws(() => pruneSqliteBuild(dir), /binding is missing/);
    assert.equal(pruneSqliteBuild(path.join(dir, "nowhere")), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("aliases are read off the links, scoped ones included", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-stage-"));
  fakeVendor(dir);
  try {
    assert.deepEqual(collectModuleAliases(dir), {
      "mediasoup-f2b066850faeed90": "mediasoup",
      "@scope/pkg-0123456789abcdef": "@scope/pkg",
    });
    assert.deepEqual(collectModuleAliases(path.join(dir, "nowhere")), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a mac or windows package leaves every Linux binary behind, and sharp's WebAssembly build", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-stage-"));
  const vendorDir = path.join(dir, "server");
  const rendererDir = path.join(dir, "renderer");
  const outDir = path.join(dir, "desktop");
  fakeVendor(vendorDir);
  stage(rendererDir, { "game/public/manifest.json": "{}" });
  try {
    const report = await stageDesktopPayload({ vendorDir, rendererDir, outDir, platform: "darwin", arch: "arm64" });
    assert.deepEqual(report.foreign, ["node_modules/mediasoup/worker", "node_modules/onnxruntime-node/bin/napi-v6/linux"]);
    const left = listFiles(outDir);
    assert.ok(!left.some((file) => file.includes("@img/") || file.includes("/sharp/lib/")));
    assert.ok(left.includes(`${MODULES_DIR}/sharp/index.js`), "the stand-in answers sharp's import on every desktop");
    assert.ok(left.includes(`${MODULES_DIR}/onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.dylib`));
    assert.ok(!left.some((file) => file.includes("linux")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the embedding runtime reaches every desktop package, not only Linux", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-stage-"));
  const vendorDir = path.join(dir, "server");
  const install = path.join(dir, "install", "node_modules");
  const rendererDir = path.join(dir, "renderer");
  const outDir = path.join(dir, "desktop");
  const NAPI = "onnxruntime-node/bin/napi-v6";
  // What the server's standalone trace ships: the linux/x64 binding alone.
  stage(vendorDir, {
    "server.js": "x",
    "package.json": "{}",
    "odm-payload.json": JSON.stringify({ serverVersion: "1.0.0", builtAt: "now" }),
    "node_modules/onnxruntime-node/package.json": "{}",
    "node_modules/onnxruntime-node/dist/index.js": "x",
    [`node_modules/${NAPI}/linux/x64/onnxruntime_binding.node`]: "traced",
  });
  // The full install the payload is built from carries every platform.
  stage(install, {
    [`${NAPI}/linux/x64/onnxruntime_binding.node`]: "install",
    [`${NAPI}/linux/arm64/onnxruntime_binding.node`]: "x",
    [`${NAPI}/win32/x64/onnxruntime_binding.node`]: "win",
    [`${NAPI}/win32/x64/onnxruntime.dll`]: "win",
    [`${NAPI}/win32/arm64/onnxruntime_binding.node`]: "x",
    [`${NAPI}/darwin/arm64/onnxruntime_binding.node`]: "mac",
  });
  stage(rendererDir, { "game/public/manifest.json": "{}" });
  try {
    assert.deepEqual(addEmbeddingBindings(vendorDir, install), ["darwin/arm64", "win32/x64"]);
    // Only packaged targets are added, and the traced binding is kept as is.
    const vendored = listFiles(path.join(vendorDir, "node_modules", NAPI));
    assert.deepEqual(vendored, [
      "darwin/arm64/onnxruntime_binding.node",
      "linux/x64/onnxruntime_binding.node",
      "win32/x64/onnxruntime.dll",
      "win32/x64/onnxruntime_binding.node",
    ]);
    assert.equal(fs.readFileSync(path.join(vendorDir, "node_modules", NAPI, "linux/x64/onnxruntime_binding.node"), "utf8"), "traced");
    // A second run adds nothing.
    assert.deepEqual(addEmbeddingBindings(vendorDir, install), []);

    await stageDesktopPayload({ vendorDir, rendererDir, outDir, platform: "win32", arch: "x64" });
    const left = listFiles(outDir).filter((file) => file.includes("napi-v6"));
    assert.deepEqual(left, [
      `${MODULES_DIR}/${NAPI}/win32/x64/onnxruntime.dll`,
      `${MODULES_DIR}/${NAPI}/win32/x64/onnxruntime_binding.node`,
    ]);
    assert.throws(() => addEmbeddingBindings(vendorDir, path.join(dir, "nowhere")), /No onnxruntime-node bindings/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the stand-in answers sharp's import, takes the optimizer's utility calls and refuses to make a picture", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-stage-"));
  try {
    assert.equal(writeSharpStandIn(dir), "node_modules/sharp");
    const sharp = createRequire(path.join(dir, "server.js"))("sharp");
    assert.equal(typeof sharp, "function");
    assert.throws(() => sharp(Buffer.alloc(4)), /not bundled with the desktop app/);
    assert.equal(sharp.concurrency(), 1);
    assert.equal(sharp.cache({ memory: 50 }), undefined);
    assert.equal(sharp.block({ operation: ["VipsForeignLoad"] }), undefined);
    assert.equal(sharp.unblock({ operation: [] }), undefined);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, "node_modules", "sharp", "package.json"), "utf8"));
    assert.equal(meta.name, "sharp");
    assert.equal(meta.private, true);
    // A real sharp left behind is replaced, not merged with.
    fs.writeFileSync(path.join(dir, "node_modules", "sharp", "lib.js"), "x");
    writeSharpStandIn(dir);
    assert.deepEqual(fs.readdirSync(path.join(dir, "node_modules", "sharp")).sort(), ["index.js", "package.json"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A payload whose embedding runtime requires something the prune took is a
// failed build, not a desktop that quietly searches by word (issue #163).
test("staging loads the embedding runtime it ships, and fails when it cannot", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-stage-"));
  const vendorDir = path.join(dir, "server");
  const rendererDir = path.join(dir, "renderer");
  const outDir = path.join(dir, "desktop");
  const binding = `node_modules/onnxruntime-node/bin/napi-v6/${process.platform}/${process.arch}/onnxruntime_binding.node`;
  fakeVendor(vendorDir);
  stage(vendorDir, {
    "node_modules/@huggingface/transformers/package.json": JSON.stringify({ name: "@huggingface/transformers", main: "index.js" }),
    // What the real Node build does as it loads: require sharp, whatever it will be used for.
    "node_modules/@huggingface/transformers/index.js": 'require("sharp"); module.exports = { pipeline() {} };',
    [binding]: "x",
  });
  stage(rendererDir, { "game/public/manifest.json": "{}" });
  try {
    const report = await stageDesktopPayload({ vendorDir, rendererDir, outDir });
    assert.equal(report.runtime, "checked");
    assert.ok(fs.existsSync(path.join(outDir, MODULES_DIR, "@huggingface", "transformers", "index.js")));

    const elsewhere = process.platform === "win32" ? "linux" : "win32";
    assert.equal(checkEmbeddingRuntime(vendorDir, elsewhere, process.arch), `skipped: staged for ${elsewhere}/${process.arch} on ${process.platform}/${process.arch}`);
    fs.rmSync(path.join(vendorDir, "node_modules", "onnxruntime-node"), { recursive: true });
    assert.equal(checkEmbeddingRuntime(vendorDir), `skipped: onnxruntime-node has no ${process.platform}/${process.arch} binding`);

    stage(vendorDir, {
      [binding]: "x",
      "node_modules/@huggingface/transformers/index.js": 'require("libvips-that-went"); module.exports = {};',
    });
    await assert.rejects(stageDesktopPayload({ vendorDir, rendererDir, outDir }), /cannot load the embedding runtime[^]*libvips-that-went/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Against the server's real install: the runtime the payload ships still
// requires sharp as it loads (so the stand-in is still needed), and loads
// with the stand-in in sharp's place (so the stand-in is still enough).
// Symlinks are kept as paths so every require resolves inside the scratch
// tree, where sharp is the stand-in and nothing else.
const transformersDir = path.join(findServerDir(repo), "node_modules", "@huggingface", "transformers");
test("the server's embedding runtime loads with the stand-in where sharp was", { skip: !fs.existsSync(transformersDir) }, () => {
  const installModules = path.dirname(path.dirname(transformersDir));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-stage-"));
  const modules = path.join(dir, "node_modules");
  const load = () =>
    spawnSync(
      process.execPath,
      ["--preserve-symlinks", "--preserve-symlinks-main", "-e", 'require("@huggingface/transformers"); console.log("loaded")'],
      { cwd: dir, encoding: "utf8", timeout: 120_000, env: { ...process.env, HF_HUB_OFFLINE: "1", NODE_PATH: modules } },
    );
  try {
    fs.mkdirSync(path.join(modules, "@huggingface"), { recursive: true });
    for (const name of fs.readdirSync(installModules)) {
      if (name === "sharp" || name === "@img" || name === "@huggingface" || name.startsWith(".")) continue;
      fs.symlinkSync(path.join(installModules, name), path.join(modules, name), "junction");
    }
    for (const name of fs.readdirSync(path.join(installModules, "@huggingface"))) {
      fs.symlinkSync(path.join(installModules, "@huggingface", name), path.join(modules, "@huggingface", name), "junction");
    }
    const without = load();
    assert.notEqual(without.status, 0, "the runtime no longer needs sharp as it loads; the stand-in can go");
    assert.match(without.stderr, /Cannot find module 'sharp'/);
    writeSharpStandIn(dir);
    const withStandIn = load();
    assert.equal(withStandIn.status, 0, withStandIn.stderr);
    assert.match(withStandIn.stdout, /loaded/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
