// The running app's own window, driven over its DevTools port the way a
// player's hands drive it: the words on the page are read, a control is
// clicked by the words on it, a field is typed into by its label. Shared by
// the release's click-through checks (smoke-first-table.mjs,
// smoke-room-code.mjs). Node 22's own WebSocket; no dependency.
//
// The app must have been started with --remote-debugging-port=<port>.
import fs from "node:fs";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The shell's own page, which draws the home and the app's own world.
export const SHELL_PAGE = /renderer\/index\.html/;

// Every page the app on `port` is showing right now, [] before it listens.
export async function pagesOn(port) {
  try {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return targets.filter((target) => target.type === "page");
  } catch {
    return [];
  }
}

async function connect(page) {
  const socket = new globalThis.WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("the DevTools socket did not open"));
  });
  let last = 0;
  const waiting = new Map();
  socket.onmessage = (message) => {
    const data = JSON.parse(message.data);
    waiting.get(data.id)?.(data);
    waiting.delete(data.id);
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      last += 1;
      waiting.set(last, resolve);
      socket.send(JSON.stringify({ id: last, method, params }));
    });
  return { send, close: () => socket.close() };
}

// In the page: the words on a control, as a player reads them.
const LABEL = `(element) => (element.innerText || element.value || element.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim()`;
const CONTROLS = `() => [...document.querySelectorAll("button, a, [role=button]")].filter((element) => element.getClientRects().length && !element.disabled)`;
// In the page: a value put into a field the way a keyboard does as far as
// the page can tell (the screens are controlled inputs).
const FILL = `(field, text) => {
  field.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
}`;

// The page of the app on `port` whose address matches `match`, once it is
// there. `name` is who this window is in what the check prints.
export async function openWindow(port, { match = SHELL_PAGE, timeout = 120_000, name = "" } = {}) {
  let target = null;
  for (const until = Date.now() + timeout; !target && Date.now() < until; ) {
    target = (await pagesOn(port)).find((page) => match.test(page.url)) ?? null;
    if (!target) await sleep(1000);
  }
  if (!target) throw new Error(`the app opened no window on DevTools port ${port} in ${timeout / 1000} seconds`);
  const page = await connect(target);
  const said = (line) => console.log(name ? `  ${name}: ${line}` : `  ${line}`);

  async function run(expression) {
    const answer = await page.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    const thrown = answer.result?.exceptionDetails;
    if (thrown) throw new Error(`the page threw: ${thrown.exception?.description ?? thrown.text}`);
    return answer.result?.result?.value;
  }

  // "" while the page is still loading: the window is up before its document.
  const words = () => run(`(document.body?.innerText ?? "").replace(/\\s+/g, " ").trim()`);

  // Waits until the page says `pattern`, and gives back what matched.
  // `never` is what must not appear meanwhile: the failures these checks
  // exist for are sentences on the page.
  async function see(pattern, what, timeout = 60_000, never = null) {
    for (const until = Date.now() + timeout; Date.now() < until; await sleep(500)) {
      const text = await words();
      if (never && never.test(text)) throw new Error(`${what}: the page says "${never.exec(text)[0]}"`);
      const found = pattern.exec(text);
      if (found) return found;
    }
    throw new Error(`${what}: the page never said ${pattern} in ${timeout / 1000} seconds`);
  }

  // Clicks the control whose words are `label`, or begin with it (a card's
  // title comes before its description). `optional` gives up quietly.
  async function click(label, { optional = false, timeout = 30_000 } = {}) {
    const press = `(() => {
      const label = ${LABEL};
      const want = ${JSON.stringify(label.toLowerCase())};
      const controls = (${CONTROLS})();
      const hit = controls.find((element) => label(element).toLowerCase() === want) ?? controls.find((element) => label(element).toLowerCase().startsWith(want));
      if (!hit) return false;
      hit.scrollIntoView({ block: "center" });
      hit.click();
      return true;
    })()`;
    for (const until = Date.now() + (optional ? 4000 : timeout); Date.now() < until; await sleep(500)) {
      if (await run(press)) {
        said(`clicked ${label}`);
        return true;
      }
    }
    if (optional) return false;
    throw new Error(`no "${label}" to click`);
  }

  // Types into the text field labelled `label`.
  async function type(label, text) {
    const typed = await run(`(() => {
      const want = ${JSON.stringify(label.toLowerCase())};
      const field = [...document.querySelectorAll("input")].find(
        (element) => element.type === "text" && element.getClientRects().length && (element.labels?.[0]?.innerText ?? "").trim().toLowerCase().startsWith(want),
      );
      if (!field) return false;
      (${FILL})(field, ${JSON.stringify(text)});
      return true;
    })()`);
    if (!typed) throw new Error(`no text field labelled ${label}`);
    said(`typed ${text}`);
  }

  // Types into the field a selector names, for the one whose label is drawn
  // rather than written (the home's room code boxes).
  async function typeInto(selector, text) {
    const typed = await run(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      if (!field) return false;
      (${FILL})(field, ${JSON.stringify(text)});
      return true;
    })()`);
    if (!typed) throw new Error(`no field ${selector}`);
    said(`typed ${text}`);
  }

  // A wizard step: the click, and the words that show it took. A click that
  // lands while the last step is still sliding out is not heard, so it is
  // made again until the page moves on.
  async function step(label, pattern, what) {
    for (let tries = 0; tries < 5; tries += 1) {
      await sleep(1200);
      await click(label);
      if (await see(pattern, what, 8000).then(() => true, () => false)) return;
    }
    throw new Error(`${what}: "${label}" did not lead to ${pattern}`);
  }

  async function screenshot(file) {
    const shot = await page.send("Page.captureScreenshot", { format: "png" });
    if (shot.result?.data) fs.writeFileSync(file, Buffer.from(shot.result.data, "base64"));
  }

  return { run, words, see, click, type, typeInto, step, screenshot, close: page.close };
}
