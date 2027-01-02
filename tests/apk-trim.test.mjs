import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  LIMITS,
  apkFaults,
  looksMinified,
  readZip,
  repeatedFiles,
  strayFiles,
  symbolSections,
  weighParts,
} from "../mobile/scripts/check-apk-trim.mjs";

const MB = 1024 * 1024;
const MINIFIED = `const a=${"x(1,2);".repeat(2000)}`;
const WRITTEN = "  const answer = ask(question);\n".repeat(400);

const entry = (name, text = "", packed = text.length) => ({
  name,
  packed,
  size: text.length,
  read: () => Buffer.from(text, "latin1"),
});

// A 64-bit ELF with just the named sections, as the loader and strip see it.
function elf(names) {
  const strings = Buffer.from(`\0${names.join("\0")}\0.shstrtab\0`, "latin1");
  const all = ["", ...names, ".shstrtab"];
  const table = 64 + strings.length;
  const file = Buffer.alloc(table + 64 * all.length);
  file.writeUInt32BE(0x7f454c46, 0);
  file[4] = 2;
  file.writeBigUInt64LE(BigInt(table), 40);
  file.writeUInt16LE(64, 58);
  file.writeUInt16LE(all.length, 60);
  file.writeUInt16LE(all.length - 1, 62);
  strings.copy(file, 64);
  all.forEach((name, index) => {
    file.writeUInt32LE(name ? strings.indexOf(`\0${name}\0`) + 1 : 0, table + index * 64);
    file.writeBigUInt64LE(64n, table + index * 64 + 24);
  });
  return file.toString("latin1");
}

const APK = [
  entry("assets/server-payload.zip.xz"),
  entry("assets/public/game/chunks/play.js", MINIFIED),
  entry("assets/public/game/icons/glyph/die-d20.webp"),
  entry("lib/arm64-v8a/libnode.so", elf([".text", ".dynsym"])),
  entry("classes.dex"),
  entry("resources.arsc"),
];
const PAYLOAD = [
  entry("server.js"),
  entry("LICENSE"),
  entry(".next/static/chunks/play.js", MINIFIED),
  entry(".next/server/chunks/prompts.js", WRITTEN),
];

test("an APK with what it should carry passes", () => {
  assert.deepEqual(apkFaults(APK, PAYLOAD), []);
});

test("each part is held to its own limit", () => {
  for (const { part, limit } of LIMITS) {
    const name = {
      "server payload": "assets/server-payload.zip.xz",
      pictures: "assets/public/game/a.webp",
      "app screens": "assets/public/game/a.woff2",
      "native libraries": "lib/arm64-v8a/a.so",
      "Java code": "classes2.dex",
      "Android resources": "res/a.xml",
      "the rest": "assets/model.tflite",
    }[part];
    const weighed = weighParts([entry(name, "", limit * MB)]).filter(({ mb }) => mb > 0);
    assert.deepEqual(weighed, [{ part, limit, mb: limit }]);
    const faults = apkFaults([...APK, entry(name, "", (limit + 0.1) * MB)], PAYLOAD);
    assert.equal(faults.length, 1, part);
    assert.match(faults[0], new RegExp(`^${part}: .*over the limit`));
  }
});

test("files nothing on the phone opens are named, in the APK and in its server", () => {
  const stray = [
    ".next/static/chunks/a.js.map",
    "src/lib/db.ts",
    "node_modules/zod/README.md",
    "node_modules/zod/tests/string.js",
    "node_modules/zod/string.test.js",
    "public/ambience/tavern/hearth.ogg",
    "public/assets/themes/frost/art-provenance.json",
  ];
  assert.equal(strayFiles(stray).length, stray.length);
  assert.deepEqual(strayFiles(["node_modules/zod/LICENSE.md", "content/open5e.sqlite", ".next/server/app/api/workshops/test-fight/route.js"]), []);
  assert.equal(apkFaults([...APK, entry("assets/public/app.js.map")], PAYLOAD).length, 1);
  assert.match(apkFaults(APK, [...PAYLOAD, entry("docs/a.md")])[0], /^server payload: docs\/a\.md/);
});

test("written code, an unstripped library and a second processor are faults", () => {
  assert.equal(looksMinified(MINIFIED), true);
  assert.equal(looksMinified(WRITTEN), false);
  assert.match(apkFaults([...APK, entry("assets/public/app.js", WRITTEN)], PAYLOAD)[0], /app\.js is not minified/);
  assert.deepEqual(symbolSections(Buffer.from(elf([".text", ".symtab", ".debug_info"]), "latin1")), [".symtab", ".debug_info"]);
  assert.match(apkFaults([...APK, entry("lib/arm64-v8a/libx.so", elf([".debug_line"]))], PAYLOAD)[0], /not stripped \(\.debug_line\)/);
  assert.match(apkFaults([...APK, entry("lib/x86_64/libnode.so", elf([".text"]))], PAYLOAD)[0], /arm64-v8a and x86_64/);
});

test("a large file carried twice is a fault, a package under two names is not", () => {
  const big = "a picture".repeat(10_000);
  const twice = [entry("assets/public/a.webp", big, 1), entry("assets/public/b.webp", big, 1), entry("assets/public/c.webp", big.replace("a", "b"), 1)];
  assert.deepEqual(repeatedFiles(twice), ["the same file 2 times: assets/public/a.webp, assets/public/b.webp"]);
  assert.equal(apkFaults([...APK, ...twice], PAYLOAD).length, 1);
  assert.deepEqual(apkFaults(APK, [...PAYLOAD, entry("node_modules/a/x.wasm", big), entry("node_modules/a-1f/x.wasm", big)]), []);
});

test("a zip's names, sizes and contents are read from it", { skip: process.platform === "win32" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-trim-"));
  try {
    fs.mkdirSync(path.join(dir, "in"));
    fs.writeFileSync(path.join(dir, "in", "long.txt"), "hello ".repeat(500));
    fs.writeFileSync(path.join(dir, "in", "short.txt"), "x");
    execFileSync("zip", ["-q", "-r", "a.zip", "in"], { cwd: dir });
    const entries = readZip(fs.readFileSync(path.join(dir, "a.zip")));
    const long = entries.find(({ name }) => name === "in/long.txt");
    assert.deepEqual(entries.map(({ name }) => name).sort(), ["in/long.txt", "in/short.txt"]);
    assert.equal(long.size, 3000);
    assert.ok(long.packed < 200);
    assert.equal(long.read().toString(), "hello ".repeat(500));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
