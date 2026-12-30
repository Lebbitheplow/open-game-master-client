import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { serverDir as findServerDir } from "../scripts/server-dir.mjs";
import {
  APP_LANGUAGES, SHELL_LABELS, SHELL_RU, SHELL_TR, SHELL_ZH, SHELL_ZH_SHARED, appLanguage, formatShellText, isAppLanguageChoice, readAppLanguageChoice, shellText,
  localizeShellComputed, localizeShellLabel, localizeShellPlaceholder, localizeShellText, localizeShellTitle, messageText, shellFailure, syncShellLanguage,
  transferErrorText, transferPhaseText,
} from "../src/renderer/shell-language.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const catalogDir = path.join(findServerDir(repo), "src", "lib", "i18n");

test("the shell offers every interface language and automatic mode", () => {
  assert.deepEqual(APP_LANGUAGES.map(([value]) => value), ["auto", "en", "fr", "es", "de", "zh", "tr", "ru"]);
  assert.deepEqual(APP_LANGUAGES.find(([value]) => value === "ru"), ["ru", "Русский"]);
  assert.equal(isAppLanguageChoice("ru"), true);
  assert.deepEqual(APP_LANGUAGES.find(([value]) => value === "tr"), ["tr", "Türkçe"]);
  assert.equal(isAppLanguageChoice("tr"), true);
  assert.equal(isAppLanguageChoice("zh"), true);
  assert.equal(isAppLanguageChoice("de"), true);
  assert.equal(isAppLanguageChoice("it"), false);
});

test("the first shell paint reads the existing reader preference", () => {
  const values = new Map([["odm.locale", "de"], ["campaign.language", "spanish"]]);
  const storage = { getItem: (key) => values.get(key) ?? null };
  assert.equal(readAppLanguageChoice(storage), "de");
  assert.equal(appLanguage(readAppLanguageChoice(storage), "en"), "de");
  assert.equal(values.get("campaign.language"), "spanish");
  values.set("odm.locale", "tr");
  assert.equal(readAppLanguageChoice(storage), "tr");
  assert.equal(appLanguage(readAppLanguageChoice(storage), "en"), "tr");
  values.set("odm.locale", "bogus");
  assert.equal(readAppLanguageChoice(storage), "auto");
  assert.equal(readAppLanguageChoice({ getItem() { throw new Error("blocked"); } }), "auto");
});

test("automatic follows the currently resolved locale, with English fallback", () => {
  assert.equal(appLanguage("auto"), "en");
  assert.equal(appLanguage("auto", "es-MX"), "es");
  assert.equal(appLanguage("auto", "fr-CA"), "fr");
  assert.equal(appLanguage("auto", "pt-BR"), "en");
  assert.equal(appLanguage("auto", "zh-CN"), "zh");
  assert.equal(appLanguage("auto", "tr"), "tr");
  assert.equal(appLanguage("auto", "tr-TR"), "tr");
  assert.equal(appLanguage("en", "tr-TR"), "en");
  assert.equal(appLanguage("auto", "ru-RU"), "ru");
  assert.equal(appLanguage("en", "de"), "en");
});

test("shell navigation and first-run AI choices use the selected language", () => {
  assert.equal(shellText("Story AI", "de"), "Erzähler-KI");
  assert.equal(shellText("Admin panel", "de"), "Admin-Bereich");
  assert.equal(shellText("Settings", "es"), "Ajustes");
  assert.equal(shellText("A person at the table", "fr"), "Une personne à la table");
  assert.equal(shellText("Campaign-specific title", "de"), "Campaign-specific title");
  assert.equal(shellText("constructor", "fr"), "constructor");
  assert.equal(shellText("Settings", "zh"), "设置");
  assert.equal(shellText("Campaign-specific title", "zh"), "Campaign-specific title");
  assert.equal(shellText("constructor", "zh"), "constructor");
  assert.equal(shellText("Settings", "tr"), "Ayarlar");
  assert.equal(shellText("Room code", "tr"), "Oda kodu");
  assert.equal(shellText("Campaign-specific title", "tr"), "Campaign-specific title");
  assert.equal(shellText("constructor", "tr"), "constructor");
  assert.equal(shellText("Terms", "en"), "Terms");
  assert.equal(shellText("Settings", "ru"), "Настройки");
  assert.equal(shellText("Campaign-specific title", "ru"), "Campaign-specific title");
  assert.equal(shellText("constructor", "ru"), "constructor");
});

// The shell's few words and the game's catalogs are read side by side: the
// title bar says Rulebook, the world's menu says Rulebook, and a French reader
// met "Votre première histoire" in one and "Ton premier conte" in the other.
test("shell words read as the server's catalogs read them", { skip: !fs.existsSync(path.join(catalogDir, "fr.json")) }, () => {
  const catalogs = { de: 0, fr: 1, es: 2 };
  // A catalog may mark where a long word breaks in a narrow heading (a soft
  // hyphen). The shell's labels stand in one-line menus, some of them the
  // system's own, which can draw that mark, so they are written without it.
  const plain = (text) => text.replaceAll("\u00ad", "");
  for (const [language, index] of Object.entries(catalogs)) {
    const { messages } = JSON.parse(fs.readFileSync(path.join(catalogDir, `${language}.json`), "utf8"));
    for (const [key, values] of Object.entries(SHELL_LABELS)) {
      // A line a language does not carry yet reads English in the shell.
      if (values[index] !== undefined && Object.hasOwn(messages, key)) assert.equal(values[index], plain(messages[key]), `${language} "${key}"`);
    }
  }
});

test("the shell's French says tu, as the catalogs do", () => {
  for (const [key, [, fr]] of Object.entries(SHELL_LABELS)) {
    if (fr === undefined) continue;
    assert.doesNotMatch(fr, /\b(vous|votre|vos)\b/i, key);
  }
});

test("German includes entry and AI setup copy without changing the existing fallback", () => {
  for (const [english, german] of [
    ["Name your adventurer", "Wie heißt dein Abenteurer?"],
    ["Room code, server address or invite link", "Raumcode, Serveradresse oder Einladungslink"],
    ["Connect an OpenAI-compatible API key", "OpenAI-kompatiblen API-Schlüssel hinterlegen"],
    ["Install speech to text", "Spracheingabe installieren"],
  ]) {
    assert.equal(shellText(english, "de"), german);
    for (const language of ["en", "es", "fr"]) assert.equal(shellText(english, language), english);
  }
  assert.equal(shellText("Save and play", "de"), "Speichern und losspielen");
});

test("German hardware copy formats measured values but preserves model names", () => {
  const format = "Free and private: this computer runs {model}, a {size} GB download the app sets up for you.";
  const values = { model: "Qwen3.6-35B-A3B", size: 16.9 };
  assert.match(formatShellText(format, values, "de"), /Qwen3\.6-35B-A3B.*16,9 GB/);
  assert.match(formatShellText(format, values, "en"), /Qwen3\.6-35B-A3B.*16\.9 GB/);
  // French and Spanish write the comma too, around English words for now.
  assert.match(formatShellText(format, values, "fr"), /this computer runs Qwen3\.6-35B-A3B, a 16,9 GB/);
  assert.match(formatShellText(format, values, "es"), /this computer runs Qwen3\.6-35B-A3B, a 16,9 GB/);
});

// One table for every language: the German lines sit in it beside the
// first words, so a French or Spanish word is added to a line and no code
// changes. A table of German's own had also slipped past the check above.
test("every shell line is in the one table, whole or German so far", () => {
  const source = fs.readFileSync(path.join(repo, "src", "renderer", "shell-language.ts"), "utf8");
  assert.doesNotMatch(source, /language === "de" &&|GERMAN_SHELL_TEXT/);
  for (const [key, values] of Object.entries(SHELL_LABELS)) {
    assert.ok(values.length === 1 || values.length === 3, key);
    for (const said of values) {
      assert.deepEqual([...said.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), [...key.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), key);
    }
  }
  assert.equal(shellText("{agent} was not found on this machine.", "de"), shellText("{agent} was not found on this computer.", "de"));
  assert.equal(shellText("Your world on this computer", "de"), "Deine Welt auf diesem Computer");
});

// Simplified Chinese has its own table (SHELL_ZH): every
// shell line has its Chinese, each keeps the English line's placeholders, and
// a word the server's zh.json also carries reads the same in both.
test("the shell's Chinese covers every line and reads as the server's catalog", () => {
  for (const key of Object.keys(SHELL_LABELS)) assert.ok(Object.hasOwn(SHELL_ZH_SHARED, key), key);
  for (const [key, value] of Object.entries(SHELL_ZH_SHARED)) assert.equal(SHELL_ZH[key], value, key);
  for (const [key, said] of Object.entries(SHELL_ZH)) {
    assert.deepEqual([...said.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), [...key.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), key);
    assert.doesNotMatch(said, /您/, key);
  }
  const file = path.join(catalogDir, "zh.json");
  if (!fs.existsSync(file)) return;
  const { messages } = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const [key, said] of Object.entries(SHELL_ZH)) {
    if (Object.hasOwn(messages, key)) assert.equal(said, messages[key], `zh "${key}"`);
  }
  assert.equal(formatShellText("{size} GB of graphics memory", { size: 16.9 }, "zh"), "16.9 GB 显存");
});

test("the shell's Turkish covers the full catalog and preserves interpolation", () => {
  // Keep the common key set independently anchored even if the same key
  // goes missing in both the Turkish and Russian tables.
  for (const key of Object.keys(SHELL_ZH_SHARED)) assert.ok(Object.hasOwn(SHELL_TR, key), key);
  for (const key of Object.keys(SHELL_RU)) assert.ok(Object.hasOwn(SHELL_TR, key), key);
  for (const [key, said] of Object.entries(SHELL_TR)) {
    const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    assert.deepEqual(placeholders(said), placeholders(key), key);
  }
  assert.equal(formatShellText("{size} GB of graphics memory", { size: 16.9 }, "tr"), "16,9 GB grafik belleği");
  assert.equal(formatShellText("{origin}, server {version}", { origin: "play.example.com", version: "0.46.0" }, "tr"), "play.example.com, sunucu 0.46.0");
});

const turkishCatalog = path.join(catalogDir, "tr.json");
test("the shell's Turkish uses the same terms as the game's Turkish catalog", { skip: !fs.existsSync(turkishCatalog) }, () => {
  const { messages } = JSON.parse(fs.readFileSync(turkishCatalog, "utf8"));
  assert.equal(messages.Language, "Dil");
  for (const [key, said] of Object.entries(SHELL_TR)) {
    if (Object.hasOwn(messages, key)) assert.equal(said, messages[key], `tr "${key}"`);
  }
});

test("the shell's Russian covers every line and preserves interpolation", () => {
  for (const key of Object.keys(SHELL_TR)) assert.ok(Object.hasOwn(SHELL_RU, key), key);
  for (const [key, said] of Object.entries(SHELL_RU)) {
    const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    assert.deepEqual(placeholders(said), placeholders(key), key);
  }
  assert.equal(formatShellText("{size} GB of graphics memory", { size: 16.9 }, "ru").startsWith("16,9"), true);
});

const russianCatalog = path.join(catalogDir, "ru.json");
test("the shell's Russian uses the same terms as the game's Russian catalog", { skip: !fs.existsSync(russianCatalog) }, () => {
  const { messages } = JSON.parse(fs.readFileSync(russianCatalog, "utf8"));
  assert.equal(messages.Language, "Язык");
  for (const [key, said] of Object.entries(SHELL_RU)) {
    if (Object.hasOwn(messages, key)) assert.equal(said, messages[key], `ru "${key}"`);
  }
});

test("Chinese covers the tour, drawer, sharing, media, model setup and update labels", () => {
  for (const key of [
    "Play your own world", "Join a friend's table", "Guide, settings and menu", "Next", "Done",
    "Hosts", "Adventurer", "Help & guide", "Username", "Password", "Sign in", "Create account",
    "Copy link", "Share on this Wi-Fi", "Share online", "Stop sharing", "Voices and music",
    "Checking this machine", "Story model", "Add local image generation?", "Update available",
  ]) {
    assert.match(shellText(key, "zh"), /\p{Script=Han}/u, key);
    assert.equal(shellText(key, "en"), key);
  }
  for (const [language] of APP_LANGUAGES) {
    if (language === "zh" || language === "auto") continue;
    for (const key of Object.keys(SHELL_ZH)) {
      assert.doesNotMatch(shellText(key, language), /\p{Script=Han}/u, language + " " + key);
    }
  }
});

test("a world transfer localizes the embedded counters in both directions", () => {
  for (const [phase, zh] of [
    ["Fingerprinting 1 of 1943 files", "正在计算文件校验值（1/1943）"],
    ["Packing 2 of 1943 files", "正在打包文件（2/1943）"],
    ["Checking 1943 of 1943 files", "正在检查文件（1943/1943）"],
    ["Copying the database", "正在复制数据库"],
  ]) {
    assert.equal(transferPhaseText(phase, "zh"), zh);
    for (const lang of ["en", "de", "es", "fr", "tr", "ru"]) assert.equal(transferPhaseText(phase, lang), shellText(phase, lang));
  }
  assert.equal(transferPhaseText("Packing 1 of 2 files failed", "zh"), "Packing 1 of 2 files failed");
});

test("only known world transfer failures are translated, keeping filenames, versions and both space figures", () => {
  for (const [error, zh] of [
    ["The archive has no database.", "压缩包中缺少数据库。"],
    ["The world could not be swapped in; the previous one is back in place. Restart the app.", "无法替换世界，已恢复原来的世界。请重启应用。"],
    ["Another device is already using this code. Make a new one on the device that has the world.", "另一台设备正在使用此代码，请在存有世界的设备上重新生成代码。"],
    ["That QR code does not move a world.", "这不是迁移世界用的二维码。"],
    ["This world needs about 2048 MB free on this device to import.", "导入这个世界需要在此设备上预留约 2048 MB 的可用空间。"],
    ["This world needs about 64 MB free on this device.", "这个世界需要此设备有约 64 MB 的可用空间。"],
    ["Not enough room on this phone for that file: it needs about 512 MB and 0 MB is free.", "手机空间不足。此文件约需 512 MB，当前仅有 0 MB 可用。"],
    ["This world was saved by a newer Open Game Master (0.51.1). Update the app, then import it.", "此世界由较新版本的 Open Game Master（0.51.1）保存。请先更新应用再导入。"],
    ["The other device has a newer Open Game Master (0.51.1). Update the app here, then try again.", "另一台设备上的 Open Game Master 版本较新（0.51.1）。请更新本机应用后重试。"],
    ["pictures/Settings {name}.png is damaged: its fingerprint does not match.", "文件“pictures/Settings {name}.png”已损坏，校验值不符。"],
  ]) {
    assert.equal(transferErrorText(error, "zh"), zh);
    for (const lang of ["en", "de", "es", "fr", "tr", "ru"]) assert.equal(transferErrorText(error, lang), error);
  }
  for (const text of ["Settings", "constructor", "ENOENT: The archive has no database.", "Check the archive first.\nDetails"]) {
    assert.equal(transferErrorText(text, "zh"), text);
  }
  const shared = "The world could not be moved.";
  for (const lang of ["zh", "en", "de", "es", "fr", "tr", "ru"]) assert.equal(transferErrorText(shared, lang), shellText(shared, lang));
});

test("a failed request follows live language changes while host errors stay literal", (t) => {
  let lang = "zh";
  const saved = { document: globalThis.document, window: globalThis.window };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  globalThis.document = { documentElement: { lang: "pt-BR" } };
  globalThis.window = { localStorage: { getItem: () => lang } };
  const keys = ["Your world did not answer.", "The app could not reach Steam's files.", "The summary could not be copied."];
  const messages = keys.map((key) => shellFailure(key).error);
  // Even if the server returned a sentence identical to a shell key, it owns its wording.
  messages.push(keys[0]);
  const rows = messages.map((message) => localizeShellComputed({ dataset: {} }, () => messageText(message)));
  const phase = localizeShellComputed({ dataset: {} }, () => transferPhaseText("Packing 1 of 2 files"));
  const failure = localizeShellComputed({ dataset: {} }, () => transferErrorText("The archive has no database."));
  const root = { querySelectorAll: (selector) => selector === "[data-shell-computed]" ? [...rows, phase, failure] : [] };
  for (lang of ["zh", "en", "de", "es", "fr", "zh", "ru", "tr", "zh", "auto"]) {
    syncShellLanguage(root);
    keys.forEach((key, i) => assert.equal(rows[i].textContent, shellText(key, lang === "auto" ? "en" : lang)));
    assert.equal(rows.at(-1).textContent, keys[0]);
    assert.equal(phase.textContent, lang === "zh" ? "正在打包文件（1/2）" : "Packing 1 of 2 files");
    assert.equal(failure.textContent, lang === "zh" ? "压缩包中缺少数据库。" : "The archive has no database.");
  }
});

test("switching live updates marked labels, not a name, input value or checkbox", (t) => {
  const storage = { getItem: () => "zh" };
  const html = { lang: "zh" };
  const field = { dataset: {}, value: "Settings", checked: true };
  const name = { textContent: "Settings" };
  const text = { dataset: {} };
  const computed = { dataset: {} };
  const button = { dataset: {}, setAttribute(key, value) { this[key] = value; } };
  const title = { dataset: {} };
  const nodes = {
    "[data-shell-text]": [text],
    "[data-shell-label]": [button],
    "[data-shell-title]": [title],
    "[data-shell-computed]": [computed],
    "[data-shell-placeholder]": [field],
  };
  const root = { querySelectorAll: (selector) => nodes[selector] ?? [] };
  const saved = { document: globalThis.document, window: globalThis.window };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  globalThis.document = { documentElement: html };
  globalThis.window = { localStorage: storage };
  localizeShellText(text, "Next");
  localizeShellComputed(computed, () => formatShellText("Continue as {username}", { username: name.textContent }));
  localizeShellLabel(button, "Navigation", false);
  localizeShellTitle(title, () => formatShellText("Version {version}", { version: "1.0" }));
  localizeShellPlaceholder(field, "Your password");
  for (const lang of ["zh", "en", "de", "fr", "es", "zh", "tr", "ru", "zh", "en"]) {
    storage.getItem = () => lang;
    syncShellLanguage(root);
    assert.equal(text.textContent, shellText("Next", lang));
    assert.equal(button["aria-label"], shellText("Navigation", lang));
    assert.equal(button.title, undefined);
    assert.equal(title.title, formatShellText("Version {version}", { version: "1.0" }, lang));
    assert.equal(field.placeholder, shellText("Your password", lang));
    assert.equal(computed.textContent, formatShellText("Continue as {username}", { username: "Settings" }, lang));
    assert.equal(name.textContent, "Settings");
    assert.equal(field.value, "Settings");
    assert.equal(field.checked, true);
  }
});
