// The Mac bundle swap under Electron itself. Electron's fs reads a .asar
// file as a folder and plain node's does not, so only a run in the real
// program shows whether app.asar is deleted (issue 225). The asar handling is
// the same on every platform, so this needs no Mac.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const APP = "Open Game Master.app";
const self = fileURLToPath(import.meta.url);

// The smallest archive Electron accepts: a header and one file of one byte.
function tinyAsar() {
  const json = Buffer.from(JSON.stringify({ files: { "a.txt": { size: 1, offset: "0" } } }));
  const padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16 + padded);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(padded + 8, 4);
  head.writeUInt32LE(padded + 4, 8);
  head.writeUInt32LE(json.length, 12);
  json.copy(head, 16);
  return Buffer.concat([head, Buffer.from("x")]);
}

async function insideElectron() {
  const require = createRequire(import.meta.url);
  const { promises: fsp } = require("original-fs");
  const { Updater, packageAssetName } = require("../dist/main/updater.js");
  const folder = await fsp.mkdtemp(path.join(os.tmpdir(), "odm-update-asar-"));
  const apps = path.join(folder, "Applications");
  const put = async (bundle, text) => {
    await fsp.mkdir(path.join(bundle, "Contents", "Resources"), { recursive: true });
    await fsp.mkdir(path.join(bundle, "Contents", "MacOS"), { recursive: true });
    await fsp.writeFile(path.join(bundle, "Contents", "Resources", "app.asar"), tinyAsar());
    await fsp.writeFile(path.join(bundle, "Contents", "MacOS", "Open Game Master"), text);
  };
  const update = async (from, to) => {
    const bytes = Buffer.from(`zip ${to}`);
    const name = packageAssetName(to, "mac", "darwin", "arm64", "");
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const updater = new Updater("mac", from, async () => to, 0, {
      format: "",
      platform: "darwin",
      arch: "arm64",
      execPath: path.join(apps, APP, "Contents", "MacOS", "Open Game Master"),
      appImagePath: "",
      downloadsDir: () => folder,
      open: async () => undefined,
      reveal: () => undefined,
      has: async () => true,
      writable: async () => true,
      relaunch: () => undefined,
      // ditto stands in: it drops a new bundle into the staging folder.
      run: async (_command, args) => {
        await put(path.join(args[args.length - 1], APP), to);
        return { code: 0, stderr: "" };
      },
      fetchImpl: async (url) =>
        String(url).includes("/releases/tags/") ? Response.json({ assets: [{ name, digest }] }) : new Response(bytes),
    });
    await updater.downloadAndInstall();
    return {
      left: (await fsp.readdir(apps)).sort(),
      running: await fsp.readFile(path.join(apps, APP, "Contents", "MacOS", "Open Game Master"), "utf8"),
    };
  };
  try {
    await put(path.join(apps, APP), "0.12.0");
    const seen = [await update("0.12.0", "0.12.1"), await update("0.12.1", "0.12.2")];
    // What versions up to 0.42.1 left behind.
    await put(path.join(apps, `${APP}.old`), "older");
    await put(path.join(apps, ".odm-update-0.11.0", APP), "older");
    seen.push(await update("0.12.2", "0.12.3"));
    console.log(JSON.stringify(seen));
  } finally {
    await fsp.rm(folder, { recursive: true, force: true });
  }
}

if (process.versions.electron) {
  await insideElectron();
} else {
  test("a Mac update deletes app.asar with the bundle it replaces, so the next one goes through too", async () => {
    // Fetches the Electron program first when npm has not yet.
    const electron = createRequire(import.meta.url)("electron");
    const { stdout } = await promisify(execFile)(electron, [self], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
    assert.deepEqual(JSON.parse(stdout.trim().split("\n").pop()), [
      { left: [APP], running: "0.12.1" },
      { left: [APP], running: "0.12.2" },
      { left: [APP], running: "0.12.3" },
    ]);
  });
}
