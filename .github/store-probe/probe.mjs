// Temporary: what the module aliases look like from inside the Store
// package's container. Removed before this branch is offered for merge.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const appdata = process.env.APPDATA;
const dirs = fs.readdirSync(appdata).filter((name) => name.startsWith("odm-store-smoke-"));
console.log("APPDATA", appdata, dirs, "windowsStore", process.windowsStore, "node", process.versions.node, "electron", process.versions.electron);
for (const dir of dirs) {
  const run = path.join(appdata, dir, "userData", "local-server");
  const aliases = JSON.parse(fs.readFileSync(path.join(run, "odm-module-aliases.json"), "utf8"));
  const from = createRequire(path.join(run, ".next", "server", "chunks", "x.js"));
  for (const [alias, real] of Object.entries(aliases)) {
    const link = path.join(run, "node_modules", alias);
    const say = (name, fn) => {
      try {
        console.log(alias, name, fn());
      } catch (error) {
        console.log(alias, name, "THROWS", error.code, error.message);
      }
    };
    say("lstat.isSymbolicLink", () => fs.lstatSync(link).isSymbolicLink());
    say("readlink", () => fs.readlinkSync(link));
    say("realpath", () => fs.realpathSync(link));
    say("realpath.native", () => fs.realpathSync.native(link));
    say("target realpath.native", () => fs.realpathSync.native(path.join(run, "node_modules", real)));
    say("package.json through the link", () => fs.existsSync(path.join(link, "package.json")));
    say("require.resolve", () => from.resolve(alias));
  }
  // A junction naming where the package is kept on the disk, not where the
  // app sees it: does that one reach, load an ES module and a native one?
  const modules = path.join(run, "node_modules");
  for (const real of ["multilingual-stemmer", "better-sqlite3-multiple-ciphers"]) {
    const link = path.join(modules, `odm-probe-${real}`);
    try {
      fs.rmdirSync(link);
    } catch {
      // Not there yet.
    }
    fs.symlinkSync(fs.realpathSync.native(path.join(modules, real)), link, "junction");
    console.log("kept-path junction", real, fs.readlinkSync(link), "reaches", fs.existsSync(path.join(link, "package.json")));
  }
  try {
    const Database = from("odm-probe-better-sqlite3-multiple-ciphers");
    const db = new Database(":memory:");
    console.log("native module through it", db.prepare("select sqlite_version() as v").get());
  } catch (error) {
    console.log("native module through it THROWS", error.code, error.stack);
  }
  const probe = path.join(run, ".next", "server", "chunks", "odm-probe.cjs");
  fs.writeFileSync(probe, "module.exports = (id) => import(id);\n");
  const importFrom = createRequire(import.meta.url)(probe);
  for (const id of [...Object.keys(aliases), ...Object.values(aliases), "odm-probe-multilingual-stemmer"]) {
    if (!/stemmer/.test(id)) continue;
    try {
      console.log("import", id, Object.keys(await importFrom(id)).slice(0, 8));
    } catch (error) {
      console.log("import", id, "THROWS", error.code, error.stack);
    }
  }
}
