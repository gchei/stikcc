// stik.cc as an installable app: the offline service worker, and what the install page says.
// Chrome and Edge offer installation through the beforeinstallprompt event, which lets our own
// button open their install prompt. Other browsers may offer it only in their menu, or not at all.

/** Shown where the browser can't use USB devices. app.html has the same words (a test checks). */
export const NO_USB_TEXT =
  "This page only works in Chrome, Edge, Brave, Vivaldi, Opera, or another Chromium-based browser. " +
  "Safari, Firefox and iPhones can't talk to USB devices.";

/** True when running as the installed app, in its own window. */
export const isInstalledApp = () => matchMedia("(display-mode: standalone)").matches;

/** Registers the service worker that keeps the app working offline. */
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("./sw.js").catch((e) => console.warn("Offline support unavailable:", e));
}

/**
 * What the install page shows: the Install button, or a line saying why not.
 * @param {{standalone: boolean, usb: boolean, canPrompt: boolean, installed: boolean,
 *          dismissed: boolean, waited: boolean}} s
 * @returns {{button: boolean, text: string, problem: boolean}}
 */
export function installView(s) {
  if (s.standalone) return { button: false, text: "You're using the installed app.", problem: false };
  if (s.installed)
    return {
      button: false,
      text: "Installed. stik.cc opens in its own window. Next time, find it with your other apps.",
      problem: false,
    };
  if (!s.usb) return { button: false, text: NO_USB_TEXT, problem: true };
  if (s.canPrompt) return { button: true, text: "", problem: false };
  if (s.dismissed)
    return {
      button: false,
      text: "Not installed. To install it later, reload this page, or use the install icon in your browser's address bar.",
      problem: false,
    };
  if (!s.waited) return { button: false, text: "Checking whether your browser can install it…", problem: false };
  return {
    button: false,
    text:
      "Your browser isn't offering to install stik.cc. If it's already installed, open it from your apps. " +
      "If not, look for Install in your browser's menu, or open this page in Chrome or Edge.",
    problem: false,
  };
}
