import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NO_USB_TEXT, installView } from "../web/pwa.js";

const web = (f) => new URL(`../web/${f}`, import.meta.url);
const base = { standalone: false, usb: true, canPrompt: false, installed: false, dismissed: false, waited: false };

test("the install page offers the button only when the browser does", () => {
  assert.deepEqual(installView({ ...base, canPrompt: true }), { button: true, text: "", problem: false });
  assert.match(installView(base).text, /Checking/); // the browser may still offer it
  assert.match(installView({ ...base, waited: true }).text, /isn't offering/);
  assert.equal(installView({ ...base, waited: true }).button, false);
});

test("the install page says when installing is done, declined or not possible", () => {
  assert.match(installView({ ...base, installed: true }).text, /^Installed/);
  assert.match(installView({ ...base, dismissed: true, waited: true }).text, /^Not installed/);
  assert.deepEqual(installView({ ...base, usb: false, canPrompt: true }), { button: false, text: NO_USB_TEXT, problem: true });
  assert.match(installView({ ...base, standalone: true, canPrompt: true }).text, /installed app/);
});

test("both pages give the same words for a browser that can't use USB", () => {
  const html = readFileSync(web("app.html"), "utf8").replace(/\s+/g, " ");
  assert.ok(html.includes(NO_USB_TEXT), "app.html's browserWarn should match NO_USB_TEXT");
  assert.match(NO_USB_TEXT, /^This page only works in Chrome, Edge, Brave, Vivaldi, Opera, or another Chromium-based browser\./);
});

test("the manifest makes the site installable, with icons of the sizes it says", () => {
  const m = JSON.parse(readFileSync(web("manifest.webmanifest"), "utf8"));
  assert.equal(m.name, "stik.cc");
  assert.equal(m.start_url, "./");
  assert.equal(m.display, "standalone");
  const sizes = new Set(m.icons.map((i) => i.sizes));
  assert.ok(sizes.has("192x192") && sizes.has("512x512"), "Chrome wants 192 and 512 px icons");
  assert.ok(m.icons.some((i) => i.purpose === "maskable"));
  for (const icon of m.icons) {
    const png = readFileSync(web(icon.src));
    assert.equal(png.toString("latin1", 1, 4), "PNG", icon.src);
    const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    assert.equal(`${w}x${h}`, icon.sizes, icon.src);
  }
});

test("the service worker has the placeholders the build fills in", () => {
  const sw = readFileSync(web("sw.js"), "utf8");
  assert.ok(sw.includes('const VERSION = "dev";'));
  assert.ok(sw.includes("const FILES = [];"));
});
