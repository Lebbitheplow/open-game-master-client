// What a release APK may weigh and may not carry, checked in the APK itself:
// the limits below part by part, and the files that only ever cost a player
// their download (source maps, TypeScript, docs, tests, the recorded sound
// library, symbols in the native libraries, code nobody minified). Growth
// has come in quietly before: four copies of every language catalog were
// 3.4 MB of 0.45.0's download and nothing said so.
//
//   node mobile/scripts/check-apk-trim.mjs <release apk> [more apks]
//
// A limit that fails is a question, not a verdict. Look at what grew; trim
// it, or raise the limit in the same change and say there what it buys.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const MB = 1024 * 1024;
const PAYLOAD = "assets/server-payload.zip.xz";

// Each part of the download with its limit in MB, as compressed in the APK.
// The first match wins; whatever matches none of them is "the rest". Each
// stands about a tenth over what 0.45.1's build came to.
export const LIMITS = [
  { part: "server payload", limit: 25, match: (name) => name === PAYLOAD },
  { part: "pictures", limit: 80, match: (name) => name.startsWith("assets/public/") && /\.(webp|png|jpe?g|svg)$/.test(name) },
  { part: "app screens", limit: 15, match: (name) => name.startsWith("assets/public/") },
  { part: "native libraries", limit: 38, match: (name) => name.startsWith("lib/") },
  { part: "Java code", limit: 2.2, match: (name) => /^classes\d*\.dex$/.test(name) },
  { part: "Android resources", limit: 1.6, match: (name) => name === "resources.arsc" || name.startsWith("res/") },
  { part: "the rest", limit: 1.2, match: () => true },
];

// The names and sizes in a zip, from its central directory, with a reader
// for one entry's bytes. Neither the APK nor the payload is ever zip64.
export function readZip(buffer) {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("not a zip");
  const entries = [];
  let at = buffer.readUInt32LE(end + 16);
  for (let left = buffer.readUInt16LE(end + 10); left > 0; left -= 1) {
    const method = buffer.readUInt16LE(at + 10);
    const packed = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    const read = () => {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const bytes = buffer.subarray(start, start + packed);
      return method === 0 ? bytes : inflateRawSync(bytes);
    };
    if (!name.endsWith("/")) entries.push({ name, packed, size, read });
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  return entries;
}

// MB per part, in LIMITS' order.
export function weighParts(entries) {
  const parts = LIMITS.map(({ part, limit }) => ({ part, limit, mb: 0 }));
  for (const { name, packed } of entries) parts[LIMITS.findIndex(({ match }) => match(name))].mb += packed / MB;
  return parts;
}

// Files nothing on the phone opens, in the APK or in the server it unpacks.
// A licence stays whatever its name is.
const STRAY = [
  [/\.map$/, "a source map"],
  [/\.(ts|tsx|mts|cts)$/, "TypeScript source"],
  [/\.(md|markdown)$/i, "a document"],
  [/(^|\/)(__tests__|tests?|__mocks__)\/.*\.(js|mjs|cjs|json)$/, "a test"],
  [/\.(test|spec)\.(js|mjs|cjs)$/, "a test"],
  [/(^|\/)public\/ambience\//, "a recording of the sound library, which is its own download"],
  [/(^|\/)art-provenance\.json$/, "the record of how a picture was made"],
];

export function strayFiles(names) {
  const found = [];
  for (const name of names) {
    if (/(^|\/)(licen[cs]e|notice|copying)[^/]*$/i.test(name)) continue;
    const why = STRAY.find(([pattern]) => pattern.test(name))?.[1];
    if (why) found.push(`${name} is ${why}`);
  }
  return found;
}

// Minified code runs hundreds of characters to the line, and written code
// about forty. The dice library sits between, at 170: its shaders are text
// whose line breaks count.
export function looksMinified(text) {
  return text.length < 8000 || text.length / text.split("\n").length > 100;
}

// The sections `strip` takes out of a library and the loader never reads.
export function symbolSections(elf) {
  if (elf.length < 64 || elf.readUInt32BE(0) !== 0x7f454c46) return [];
  const wide = elf[4] === 2;
  const table = wide ? Number(elf.readBigUInt64LE(40)) : elf.readUInt32LE(32);
  const [each, count, names] = [0, 2, 4].map((step) => elf.readUInt16LE((wide ? 58 : 46) + step));
  if (!table || !count) return [];
  const offset = (index) => {
    const at = table + index * each;
    return wide ? Number(elf.readBigUInt64LE(at + 24)) : elf.readUInt32LE(at + 16);
  };
  const found = [];
  for (let index = 0; index < count; index += 1) {
    const from = offset(names) + elf.readUInt32LE(table + index * each);
    const name = elf.toString("latin1", from, elf.indexOf(0, from));
    if (name === ".symtab" || name.startsWith(".debug_") || name.startsWith(".zdebug_")) found.push(name);
  }
  return found;
}

// Files of at least `floor` bytes that are there more than once.
export function repeatedFiles(entries, floor = 64 * 1024) {
  const bySize = new Map();
  for (const entry of entries) {
    if (entry.size >= floor) bySize.set(entry.size, [...(bySize.get(entry.size) ?? []), entry]);
  }
  const found = [];
  for (const same of bySize.values()) {
    if (same.length < 2) continue;
    const byHash = new Map();
    for (const entry of same) {
      const hash = createHash("sha1").update(entry.read()).digest("hex");
      byHash.set(hash, [...(byHash.get(hash) ?? []), entry.name]);
    }
    for (const names of byHash.values()) if (names.length > 1) found.push(`the same file ${names.length} times: ${names.join(", ")}`);
  }
  return found;
}

// Everything wrong with one APK, as sentences; `payload` is the entries of
// the server zip inside it.
export function apkFaults(entries, payload) {
  const faults = weighParts(entries)
    .filter(({ mb, limit }) => mb > limit)
    .map(({ part, mb, limit }) => `${part}: ${mb.toFixed(1)} MB, over the limit of ${limit} MB`);
  faults.push(...strayFiles(entries.map(({ name }) => name)));
  faults.push(...strayFiles(payload.map(({ name }) => name)).map((fault) => `server payload: ${fault}`));
  const abis = new Set(entries.filter(({ name }) => name.startsWith("lib/")).map(({ name }) => name.split("/")[1]));
  if (abis.size !== 1) faults.push(`native libraries for ${[...abis].join(" and ") || "no processor"}; each APK is for one`);
  for (const { name, read } of entries) {
    if (name.startsWith("lib/")) {
      const sections = symbolSections(read());
      if (sections.length) faults.push(`${name} is not stripped (${sections.join(", ")})`);
    } else if (/^assets\/public\/.*\.(js|mjs|css)$/.test(name) && !looksMinified(read().toString("utf8"))) {
      faults.push(`${name} is not minified`);
    }
  }
  // Only what the phone's browser is sent: the server's own chunks hold the
  // GM's instructions, which are text by the line, and the payload's limit
  // speaks up if those ever stop being minified.
  for (const { name, read } of payload) {
    if (/^\.next\/static\/.*\.(js|css)$/.test(name) && !looksMinified(read().toString("utf8"))) {
      faults.push(`server payload: ${name} is not minified`);
    }
  }
  faults.push(...repeatedFiles(entries));
  // A package reached under two names is a link the zip followed into two
  // folders; its files lie side by side and xz stores the second for nothing.
  const own = payload.filter(({ name }) => !name.startsWith("node_modules/"));
  faults.push(...repeatedFiles(own).map((fault) => `server payload: ${fault}`));
  return faults;
}

function main() {
  const apks = process.argv.slice(2);
  if (!apks.length) {
    console.error("usage: node mobile/scripts/check-apk-trim.mjs <release apk> [more apks]");
    process.exit(1);
  }
  let failed = false;
  for (const apk of apks) {
    const bytes = fs.readFileSync(apk);
    const entries = readZip(bytes);
    const packed = entries.find(({ name }) => name === PAYLOAD);
    const payload = packed
      ? readZip(execFileSync("xz", ["--decompress", "--stdout"], { input: packed.read(), maxBuffer: 1024 * MB }))
      : [];
    console.log(`[check-apk-trim] ${path.basename(apk)}: ${(bytes.length / MB).toFixed(1)} MB`);
    for (const { part, mb, limit } of weighParts(entries)) console.log(`  ${part}: ${mb.toFixed(1)} of ${limit} MB`);
    const faults = packed ? apkFaults(entries, payload) : [`${PAYLOAD} is missing`];
    for (const fault of faults) console.error(`[check-apk-trim] ${fault}`);
    failed ||= faults.length > 0;
  }
  if (failed) process.exit(1);
  console.log("[check-apk-trim] nothing over its limit and nothing that should have been trimmed");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
