// The install page: an Install button that opens the browser's own install prompt.
import { installView, isInstalledApp, registerServiceWorker } from "./pwa.js";

const $ = (id) => document.getElementById(id);
// Chrome decides within a moment of loading whether to offer installation.
const WAIT_MS = 4000;

const s = {
  standalone: isInstalledApp(),
  usb: "usb" in navigator,
  canPrompt: false,
  installed: false,
  dismissed: false,
  waited: false,
};
let offer = null; // the browser's install offer: its prompt can be shown once

function render() {
  const v = installView(s);
  $("installBtn").hidden = !v.button;
  const status = $("installStatus");
  status.textContent = v.text;
  status.hidden = !v.text;
  status.classList.toggle("error", v.problem);
}

addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); // our button opens the prompt
  offer = e;
  s.canPrompt = true;
  render();
});

addEventListener("appinstalled", () => {
  offer = null;
  s.canPrompt = false;
  s.installed = true;
  render();
});

$("installBtn").addEventListener("click", async () => {
  const e = offer;
  if (!e) return;
  offer = null;
  s.canPrompt = false;
  await e.prompt();
  const { outcome } = await e.userChoice;
  if (outcome === "accepted") s.installed = true;
  else s.dismissed = true;
  render();
});

setTimeout(() => {
  s.waited = true;
  render();
}, WAIT_MS);

registerServiceWorker();
render();
