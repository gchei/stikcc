import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("the app links to its own source, on the splash and in Settings", () => {
  const repo = JSON.parse(read("package.json"))
    .repository.url.replace(/^git\+/, "")
    .replace(/\.git$/, "");
  const html = read("web/app.html");
  const links = html.match(new RegExp(`href="${repo}"`, "g")) ?? [];
  assert.equal(links.length, 2, `expected two links to ${repo}`);
});

test("naming Meshtastic comes with the trademark mark and the non-affiliation line", () => {
  const html = read("web/app.html").replace(/\s+/g, " ");
  assert.match(html, /Meshtastic® firmware/);
  assert.match(html, /Meshtastic® is a registered trademark of Meshtastic LLC\./);
  assert.match(html, /not affiliated with or endorsed by the Meshtastic project\./);
});
