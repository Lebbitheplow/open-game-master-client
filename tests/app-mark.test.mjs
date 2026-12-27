import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

// The top row's mark was once redrawn with its 20 twice the size, so the logo
// in the corner was no longer the app icon's.
test("the top row draws the app icon's d20", () => {
  const read = (file) => fs.readFileSync(new URL(file, import.meta.url), "utf8");
  const lines = (source) => [...source.matchAll(/\sd="([^"]+)"/g)].map((match) => match[1]);
  const [mark] = read("../src/renderer/dom.ts").match(/<svg class="brand-mark"[\s\S]*?<\/svg>/);
  const [die, digits, ...rest] = lines(mark);
  assert.equal(rest.length, 0);
  assert.equal(die, lines(read("../build/icon.svg")).join(" "));
  const numbers = digits.match(/-?[\d.]+/g).map(Number);
  assert.ok(Math.max(...numbers) < 40 && Math.min(...numbers) > 25, "the 20 stays inside the middle face");
});
