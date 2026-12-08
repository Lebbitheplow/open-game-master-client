// A friend joins by room code, clicked through two running copies of the
// app: the host at a new table's lobby (where smoke-first-table.mjs leaves
// it) puts its world online from the lobby's Room code card and reads the
// code off it; a second app, on a profile that has never played, types
// that code into its home, gives a name and must land in the host's party.
// These are the steps the Microsoft Store's reviewers took when 0.35.0 came
// back with "the Room Code does not function as expected and the player
// cannot join the party": the lobby showed a code while its world was
// still offline, and nothing on the card said so.
//
//   node scripts/smoke-room-code.mjs <host devtools port> <guest devtools port> [evidence dir]
//
// Both apps must have been started with --remote-debugging-port, each on
// its own profile (--user-data-dir for a second copy on one machine). The
// host shares through the project's broker like any release, so the build
// must carry its broker key (scripts/stamp-build-key.mjs): the table
// registry that turns a code into an address serves signed builds only.
import fs from "node:fs";
import path from "node:path";
import { openWindow, sleep } from "./smoke-window.mjs";

const [hostPort, guestPort, evidence] = process.argv.slice(2);
if (!/^\d+$/.test(hostPort ?? "") || !/^\d+$/.test(guestPort ?? "")) {
  console.error("usage: smoke-room-code.mjs <host devtools port> <guest devtools port> [evidence dir]");
  process.exit(1);
}

// In the page: the code on the lobby's Room code card, one letter a plate,
// "" while the card shows none.
const CODE = `[...document.querySelectorAll(".lobby-code .lobby-sigil")].map((plate) => plate.textContent.trim()).join("")`;
const ADDRESS = /https:\/\/[a-z0-9-]+\.(?:opengamemaster\.com|opendungeonmaster\.com|trycloudflare\.com)/;
const SHARE_FAILED = /Sharing online failed.{0,240}/;
const NO_TABLE = /No table answers to that code[^.]*\.|Could not reach \S+/;
const COULD_NOT = /Could not load the campaign[^.]*\.( Answered by \S+)?/;

const windows = {};

// The address must answer from outside the app before a friend is sent to
// it. The name is confirmed over DNS-over-HTTPS first: asking the system's
// resolver for a name minted seconds ago caches the "no such name".
async function reachable(address, timeout) {
  const host = new URL(address).hostname;
  let last = "no answer";
  let named = false;
  for (const until = Date.now() + timeout; Date.now() < until; await sleep(2000)) {
    try {
      if (!named) {
        const lookup = await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, {
          headers: { accept: "application/dns-json" },
          signal: AbortSignal.timeout(5000),
        });
        named = ((await lookup.json()).Answer ?? []).length > 0;
        if (!named) {
          last = "its name is not in DNS yet";
          continue;
        }
      }
      const health = await fetch(`${address}/api/health`, { signal: AbortSignal.timeout(8000) });
      if (health.ok) return;
      last = `/api/health answered ${health.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
  }
  throw new Error(`${address} never answered from outside the app (${last})`);
}

try {
  const host = (windows.host = await openWindow(hostPort, { name: "host" }));
  await host.see(/Waiting in the lobby/i, "the host's lobby");
  // A world that is not online has no code a friend could use, so the card
  // must not hold one out: it leads with the switch instead.
  const early = await host.run(CODE);
  if (early) throw new Error(`the lobby shows room code ${early} while its world is offline: a friend who types it finds no table`);
  await host.click("Share online");
  // The first share fetches the tunnel helper, tens of megabytes.
  await host.see(/Shared online/i, "sharing the world online", 8 * 60_000, SHARE_FAILED);
  let code = "";
  for (const until = Date.now() + 30_000; !code && Date.now() < until; await sleep(500)) code = await host.run(CODE);
  if (!code) throw new Error("the lobby's card shows no room code though its world is shared online");
  const address = (await host.see(ADDRESS, "the world's public address on the lobby's card"))[0];
  console.log(`  host: shared online at ${address}, room code ${code}`);
  await reachable(address, 3 * 60_000);
  console.log("  the world answers at that address from outside the app");

  const guest = (windows.guest = await openWindow(guestPort, { name: "guest" }));
  await guest.see(/Enter a friend's room code/i, "the second app's home", 120_000);
  await guest.click("End the tour", { optional: true });
  // A fresh address takes a moment to reach every resolver, so a refusal
  // the app words is asked again for a while, as a friend would; anything
  // else on the page is waited out, a slow machine included.
  for (const until = Date.now() + 3 * 60_000; ; await sleep(5000)) {
    await guest.typeInto(".tt-sigil-input", code);
    await guest.click("Join");
    const refused = await guest.see(/Your name at this table/i, "the code typed into the second app", 5 * 60_000, NO_TABLE).then(
      () => null,
      (error) => error,
    );
    if (!refused) break;
    if (Date.now() > until || !NO_TABLE.test(refused.message)) throw refused;
    console.log(`  guest: ${refused.message}; asking again`);
  }
  await guest.type("Your name at this table", "Friend");
  await guest.click("Join the table");

  // A second app that has never played unpacks its own copy of the world's
  // server to draw the table with, the slow part on Windows.
  await host.see(/PARTY · 2\/\d+\b.*\bFriend\b/i, "the friend in the host's party", 8 * 60_000);
  console.log("  host: the party is two, and Friend is in it");
  // The friend's own view of the table: a page of its own, served by the
  // second app and fed by the host.
  const table = (windows.table = await openWindow(guestPort, { match: /\/campaigns\//, timeout: 8 * 60_000, name: "guest" }));
  await table.see(/Waiting in the lobby/i, "the table in the second app", 3 * 60_000, COULD_NOT);
  await table.see(/First table/i, "the table's name in the second app");
  console.log(`a friend joined the table with its room code: ${code} led a second app to ${address} and into the lobby`);
} catch (error) {
  console.error(`[smoke-room-code] ${error instanceof Error ? error.message : String(error)}`);
  if (evidence) fs.mkdirSync(evidence, { recursive: true });
  for (const [who, page] of Object.entries(windows)) {
    console.error(`  ${who}'s page: ${(await page.words().catch(() => "(unreadable)")).slice(0, 900)}`);
    if (!evidence) continue;
    await page.screenshot(path.join(evidence, `room-code-${who}.png`)).catch(() => undefined);
    fs.writeFileSync(path.join(evidence, `room-code-${who}.txt`), await page.words().catch(() => ""));
  }
  process.exitCode = 1;
} finally {
  for (const page of Object.values(windows)) page.close();
}
// The sockets' close is not waited for: nothing else is left to do.
process.exit(process.exitCode ?? 0);
