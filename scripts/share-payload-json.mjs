// Carries each large JSON module of a server payload once.
//
// The build inlines a JSON module into every chunk that imports it, as
// JSON.parse('...'). The language catalogs, the rulebook and the item and
// creature tables are imported by pages and routes both, so server 0.54.0's
// payload held four copies of each catalog: 59 MB of text the phone unpacked
// for nothing. The packed asset hid most of it while the copies sat within
// xz's 32 MB window; a Chinese reading file that arrived between them pushed
// them apart, and the APK grew by every catalog again.
//
// A text found more than once moves to a file of its own under
// .next/server/chunks/shared-json, and each chunk calls it where the text
// was. The file hands over a function, so every module still parses an object
// of its own, exactly as before.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const SHARED_JSON_DIR = "shared-json";
// In characters. Below this a copy costs less than the file and the call that replace it.
export const SHARED_JSON_MIN_LENGTH = 16 * 1024;

const OPEN = "JSON.parse('";
// The CommonJS chunk form the server runtime loads with require(); nothing
// else (the browser's chunks, the runtime itself) has a require to call.
const CJS_CHUNK = "module.exports=[";

// Every JSON.parse('...') in a chunk whose text reaches the minimum, as
// { start, end } around the whole call. Walked by hand: a regular expression
// runs out of stack on a literal of several megabytes.
export function jsonLiterals(source, minLength = SHARED_JSON_MIN_LENGTH) {
  const found = [];
  let from = 0;
  for (;;) {
    const start = source.indexOf(OPEN, from);
    if (start < 0) return found;
    let at = start + OPEN.length;
    while (at < source.length && source[at] !== "'") at += source[at] === "\\" ? 2 : 1;
    from = at + 1;
    if (source[at + 1] !== ")") continue;
    if (at - start < minLength) continue;
    found.push({ start, end: at + 2 });
  }
}

function chunkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

// Returns how many texts are shared now, how many calls point at them, and
// the bytes their copies gave up. A second run finds nothing left to share.
export function shareChunkJson(dir) {
  const chunks = path.join(dir, ".next", "server", "chunks");
  const texts = new Map();
  const calls = [];
  for (const file of chunkFiles(chunks)) {
    const source = fs.readFileSync(file, "utf8");
    if (!source.startsWith(CJS_CHUNK)) continue;
    for (const { start, end } of jsonLiterals(source)) {
      const text = source.slice(start, end);
      const key = crypto.createHash("sha256").update(text).digest("hex").slice(0, 24);
      const seen = texts.get(key) ?? { text, count: 0 };
      seen.count += 1;
      texts.set(key, seen);
      calls.push({ file, start, end, key });
    }
  }
  const shared = calls.filter((call) => texts.get(call.key).count > 1);
  if (!shared.length) return { texts: 0, calls: 0, bytes: 0 };

  const folder = path.join(chunks, SHARED_JSON_DIR);
  fs.mkdirSync(folder, { recursive: true });
  let bytes = 0;
  let count = 0;
  for (const [key, { text, count: copies }] of texts) {
    if (copies < 2) continue;
    fs.writeFileSync(path.join(folder, `${key}.js`), `module.exports=()=>${text};\n`);
    bytes += Buffer.byteLength(text) * (copies - 1);
    count += 1;
  }
  for (const [file, inFile] of groupByFile(shared)) {
    let source = fs.readFileSync(file, "utf8");
    // Last first, so the earlier positions still hold.
    for (const { start, end, key } of [...inFile].reverse()) {
      const target = path.relative(path.dirname(file), path.join(folder, `${key}.js`)).split(path.sep).join("/");
      source = `${source.slice(0, start)}require(${JSON.stringify(target.startsWith(".") ? target : `./${target}`)})()${source.slice(end)}`;
    }
    fs.writeFileSync(file, source);
  }
  return { texts: count, calls: shared.length, bytes };
}

function groupByFile(calls) {
  const files = new Map();
  for (const call of calls) files.set(call.file, [...(files.get(call.file) ?? []), call]);
  return files;
}
