// A player's first evening, clicked through the running app's own window:
// Start playing, a name, no story AI, the sound step, New campaign, a title,
// Continue twice, Create campaign, and the lobby that must open. These are
// the steps the Microsoft Store's reviewers take, and twice they ended on
// "Could not load the campaign" (0.34.2, 0.35.0) while every check that
// asked the world's server directly passed: only the window, started the way
// a player starts it, runs the whole path.
//
//   node scripts/smoke-first-table.mjs <devtools port> [evidence dir]
//
// The app must have been started with --remote-debugging-port=<port> on a
// profile that has never played (scripts/smoke-installed.mjs does both for
// an installed build). On a failure the evidence dir gets a screenshot, the
// page's words and what the world's server answers for the new table.
import fs from "node:fs";
import path from "node:path";

const [port, evidence] = process.argv.slice(2);
if (!/^\d+$/.test(port ?? "")) {
  console.error("usage: smoke-first-table.mjs <devtools port> [evidence dir]");
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The shell's page, once the app has opened its window.
async function shellPage(timeout) {
  for (const until = Date.now() + timeout; Date.now() < until; await sleep(1000)) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find((target) => target.type === "page" && /renderer\/index\.html/.test(target.url));
      if (page) return page;
    } catch {
      // Not listening yet.
    }
  }
  throw new Error(`the app opened no window on DevTools port ${port} in ${timeout / 1000} seconds`);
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
  return {
    async run(expression) {
      const answer = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      const thrown = answer.result?.exceptionDetails;
      if (thrown) throw new Error(`the page threw: ${thrown.exception?.description ?? thrown.text}`);
      return answer.result?.result?.value;
    },
    async screenshot(file) {
      const shot = await send("Page.captureScreenshot", { format: "png" });
      if (shot.result?.data) fs.writeFileSync(file, Buffer.from(shot.result.data, "base64"));
    },
    close: () => socket.close(),
  };
}

// In the page: the words on a control, as a player reads them.
const LABEL = `(element) => (element.innerText || element.value || element.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim()`;
const CONTROLS = `() => [...document.querySelectorAll("button, a, [role=button]")].filter((element) => element.getClientRects().length && !element.disabled)`;

const page = await connect(await shellPage(120_000));
// "" while the page is still loading: the window is up before its document.
const words = () => page.run(`(document.body?.innerText ?? "").replace(/\\s+/g, " ").trim()`);

// Waits until the page says `pattern`. `never` is what must not appear
// meanwhile: the failure this check exists for is a sentence on the page.
async function see(pattern, what, timeout = 60_000, never = null) {
  let text = "";
  for (const until = Date.now() + timeout; Date.now() < until; await sleep(500)) {
    text = await words();
    if (never && never.test(text)) throw new Error(`${what}: the page says "${never.exec(text)[0]}"`);
    if (pattern.test(text)) return;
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
    if (await page.run(press)) {
      console.log(`  clicked ${label}`);
      return true;
    }
  }
  if (optional) return false;
  throw new Error(`no "${label}" to click`);
}

// Types into the text field labelled `label`, the way a keyboard does as far
// as the page can tell (the screens are controlled inputs).
async function type(label, text) {
  const typed = await page.run(`(() => {
    const want = ${JSON.stringify(label.toLowerCase())};
    const field = [...document.querySelectorAll("input")].find(
      (element) => element.type === "text" && element.getClientRects().length && (element.labels?.[0]?.innerText ?? "").trim().toLowerCase().startsWith(want),
    );
    if (!field) return false;
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(text)});
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  if (!typed) throw new Error(`no text field labelled ${label}`);
  console.log(`  typed ${text}`);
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

// What the world's server says for the table just made, asked from the page
// as the page asks it: the status and the start of the body, which the
// screen's one sentence leaves out.
const ASK_SERVER = `(async () => {
  const list = await fetch("/api/campaigns");
  const listed = await list.text();
  let id = "";
  try { id = String(JSON.parse(listed).campaigns?.[0]?.id ?? ""); } catch {}
  if (!id) return "GET /api/campaigns answered " + list.status + ": " + listed.slice(0, 600);
  const snapshot = await fetch("/api/campaigns/" + id);
  return "GET /api/campaigns/" + id + " answered " + snapshot.status + " from " + snapshot.url + ": " + (await snapshot.text()).slice(0, 1200);
})()`;

const COULD_NOT = /Could not load the campaign[^.]*\.( Answered by \S+)?/;

try {
  await see(/Begin your world/i, "the home of a fresh install", 120_000);
  await click("End the tour", { optional: true });
  await click("Start playing");
  // The first start unpacks the world's server, the slow part on Windows.
  await see(/Name your adventurer/i, "the world's first start", 300_000, /did not open|could not start/i);
  await type("Your name", "Reviewer");
  await click("Start playing");
  await see(/Story AI for this/i, "the profile and the storyteller step", 120_000, /did not open/i);
  await click("No AI");
  await see(/Voices and music/i, "the sound step");
  await click("Continue");
  await see(/Every campaign starts with an empty table/i, "the home after setup", 120_000);
  await click("New campaign");
  await see(/What is this campaign\?/i, "the new campaign screen", 120_000);
  await type("Title", "First table");
  await step("Continue", /STEP 2 \/ 3/i, "the wizard's second step");
  await step("Continue", /STEP 3 \/ 3/i, "the wizard's last step");
  await click("Create campaign");
  await see(/Waiting in the lobby/i, "the new table", 120_000, COULD_NOT);
  console.log("the first table opens in the app's own window: its lobby is on screen");
  console.log(`  ${await page.run(ASK_SERVER).catch((error) => error.message)}`.slice(0, 200));
} catch (error) {
  console.error(`[smoke-first-table] ${error instanceof Error ? error.message : String(error)}`);
  console.error(`  on the page: ${(await words().catch(() => "(unreadable)")).slice(0, 900)}`);
  console.error(`  ${await page.run(ASK_SERVER).catch((asked) => `the server could not be asked: ${asked.message}`)}`);
  if (evidence) {
    fs.mkdirSync(evidence, { recursive: true });
    await page.screenshot(path.join(evidence, "first-table.png")).catch(() => undefined);
    fs.writeFileSync(path.join(evidence, "first-table.txt"), await words().catch(() => ""));
  }
  process.exitCode = 1;
} finally {
  page.close();
}
// The socket's close is not waited for: nothing else is left to do.
process.exit(process.exitCode ?? 0);
