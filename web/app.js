// stik.cc, the front page. Runs a full Meshtastic node in this tab
// (app-runtime.js) and drives it with the official @meshtastic/core SDK.
//
// Flow: connect (auto when the stick was used here before) -> boot the firmware ->
// SDK handshake -> first-run setup if the region or name isn't set -> chat.
import { MeshDevice } from "./dist/meshtastic-core.js";
import { ADAPTERS } from "./adapters.js";
import { REGION_CODES } from "./fs-setup.js";
import { webUsbSupported, findGrantedStick, requestStick, startNode } from "./app-runtime.js";
import { createStore } from "./app-store.js";
import { createRadioMonitor, portLabel, presetParams, signalQuality, snrLimit } from "./radio-monitor.js";
import { TRACE_WAIT_MS, UNKNOWN_HOP, traceHops } from "./traceroute.js";
import { isInstalledApp, registerServiceWorker } from "./pwa.js";
import { HOP_REACTIONS, QUICK_REACTIONS, groupReactions, isReaction, joinNames, reactionText, textPacketMeta } from "./reactions.js";
import {
  BROADCAST,
  MAX_LONG_NAME_BYTES,
  MAX_SHORT_NAME_BYTES,
  MAX_TEXT_BYTES,
  PRESET_CHOICES,
  PRESET_NAMES,
  REGION_LABELS,
  byteLength,
  CHANNEL_ROLE,
  channelKeyText,
  channelName,
  checkChannelName,
  freeChannelIndex,
  checkChannelPassword,
  isWeakKey,
  keysErasedOnReset,
  heardOverTheAir,
  isDecoded,
  unreadableDmReason,
  unreadableNote,
  resolveRecipient,
  recipientLabel,
  ROLE,
  ROLE_CHOICES,
  roleLabel,
  roleChange,
  ANNOUNCE_CHOICES,
  DEFAULT_ANNOUNCE_SECS,
  FIRMWARE_ANNOUNCE_SECS,
  announceLabel,
  DEFAULT_MODEM_PRESET,
  settingsAfterReset,
  parseChannelKey,
  passwordToKey,
  clampBytes,
  convKeyFor,
  hopsLabel,
  isDefaultName,
  isPublicPsk,
  nodeId,
  parseConvKey,
  backupFileName,
  bytesToBase64,
  encodeUser,
  makeBackup,
  parseBackup,
  PKI_UNKNOWN_PUBKEY,
  PORTNUM_NODEINFO,
  presetLabel,
  radioStatusFromLog,
  stripAnsi,
  relTime,
  routingReason,
  suggestShortName,
} from "./app-util.js";

// --- Deployment settings ------------------------------------------------------
const APP_NAME = "stik.cc"; // the title of the browser tab, or of the installed app's window
const BRAND = "stik.cc"; // the name in the top bar
const DEFAULT_REGION = "US";
const DEFAULT_ADAPTER = "usb-meshstick-1262";
// Friendlier names for adapter presets; "" is the firmware's built-in MeshToad default.
const ADAPTER_LABELS = { "usb-meshstick-1262": "Elecrow MeshStick", "": "MeshToad" };
// The older MeshStick config has no RXEN pin and no DIO2 RF switch, so the stick
// never switches its antenna to transmit. Never offer it.
const HIDDEN_ADAPTERS = new Set(["meshstick-1262"]);

const SETTINGS_KEY = "nm.v1.settings";
const MANUAL_KEY = "nm.manual"; // sessionStorage: the user disconnected; don't auto-connect
const RESTORE_KEY = "nm.restore"; // sessionStorage: a backup to restore on the next start
const chatStorageKey = (num) => `nm.v1.chat.${num >>> 0}`; // as app-store.js keeps it
const LOG_LINES = 2000;
const NARROW = "(max-width: 760px)";

// --- State ----------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const state = {
  phase: "connect", // connect | boot | setup | app
  myNum: null,
  nodes: new Map(), // num -> { num, user, snr, lastHeard (ms), hopsAway }
  channels: new Map(), // index -> Channel
  lora: null, // Config.LoRaConfig
  security: null, // Config.SecurityConfig: our public and private keys
  active: "ch:0", // open conversation
  radio: "unknown", // "ok" once the firmware reports the radio started, "fail" if not
  lastRx: 0, // when we last heard any packet from another node
  unplugged: false,
};
const settings = loadSettings();
const logLines = [];
const monitor = createRadioMonitor({ myNum: () => state.myNum }); // the radio panel's data, from the log
const early = []; // text messages that arrived before we knew our node number
let runtime = null;
let device = null;
let store = null;
let usbDevice = null;
let nodeStarted = false;

// --- Small DOM helpers ---------------------------------------------------------
function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k === "style") e.style.cssText = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  e.append(...children.filter((c) => c != null));
  return e;
}

const VIEWS = { connect: "connectView", boot: "bootView", setup: "setupView", app: "appView" };
function showView(name) {
  state.phase = name;
  for (const [n, id] of Object.entries(VIEWS)) $(id).hidden = n !== name;
  $("settingsBtn").hidden = name !== "app";
  $("radioBtn").hidden = name !== "app";
  render();
}

function showBoot(title, detail = "") {
  $("bootTitle").textContent = title;
  $("bootDetail").textContent = detail;
  showView("boot");
}

function setPill(text, kind = "idle", title = "") {
  const p = $("statusPill");
  p.textContent = text;
  p.dataset.kind = kind;
  p.title = title;
}

function showBanner(text, kind = "info") {
  const b = $("banner");
  b.hidden = !text;
  b.textContent = text || "";
  b.dataset.kind = kind;
}

let toastTimer;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4000);
}

const isNarrow = () => matchMedia(NARROW).matches;

// --- Settings (per browser) -------------------------------------------------------
function loadSettings() {
  try {
    return { adapterId: DEFAULT_ADAPTER, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") };
  } catch {
    return { adapterId: DEFAULT_ADAPTER };
  }
}
function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}
function adapterFor(id) {
  if (!id || HIDDEN_ADAPTERS.has(id)) return id ? ADAPTERS[DEFAULT_ADAPTER] ?? null : null;
  return ADAPTERS[id] ?? null;
}

// --- Firmware log ----------------------------------------------------------------
function onFirmwareLog(raw, isErr) {
  const line = stripAnsi(raw); // the color codes would also defeat the \b in the radio checks
  logLines.push(line);
  if (logLines.length > LOG_LINES) logLines.splice(0, logLines.length - LOG_LINES);
  state.radio = radioStatusFromLog(line) ?? state.radio;
  (isErr ? console.warn : console.debug)(line);
  if ($("settingsDlg").open && $("diagDetails").open) scheduleLogRender();
  if (monitor.ingest(line) && $("radioDlg").open) scheduleRadioRender();
}

let logQueued = false;
function scheduleLogRender() {
  if (logQueued) return;
  logQueued = true;
  setTimeout(() => {
    logQueued = false;
    renderLog();
  }, 500);
}
function renderLog() {
  const v = $("logView");
  const atBottom = v.scrollHeight - v.scrollTop - v.clientHeight < 40;
  v.textContent = logLines.slice(-400).join("\n");
  if (atBottom) v.scrollTop = v.scrollHeight;
}

// --- Connecting and booting -----------------------------------------------------------
async function connect(dev) {
  // One tab at a time: every tab of this site shares the saved node, and a second
  // copy starting up (or restoring a backup) would fight the first over it.
  if (!(await holdNodeLock())) {
    $("connectError").textContent =
      "stik.cc is already open in another tab or window. Use that one, or close it and click Connect here.";
    $("connectError").hidden = false;
    setPill("Open elsewhere", "warn");
    return showView("connect");
  }
  usbDevice = dev;
  nodeStarted = true;
  $("connectError").hidden = true;
  setPill("Starting…", "busy");
  showBoot("Starting your node…", "Loading firmware into this tab.");
  const pendingRestore = sessionStorage.getItem(RESTORE_KEY);
  let restoreFiles;
  if (pendingRestore) {
    showBoot("Restoring your node…", "Loading firmware and your backup into this tab.");
    try {
      restoreFiles = parseBackup(pendingRestore).files;
    } catch {
      sessionStorage.removeItem(RESTORE_KEY); // checked when it was chosen; shouldn't happen
    }
  }
  try {
    runtime = await startNode({
      usbDevice: dev,
      adapter: adapterFor(settings.adapterId),
      onLog: onFirmwareLog,
      onReboot: () => location.reload(), // state is already flushed; the reload reconnects
      onFatal: fail,
      restoreFiles,
    });
  } catch (e) {
    return fail(e);
  }
  if (restoreFiles) sessionStorage.removeItem(RESTORE_KEY); // it's in IndexedDB now
  showBoot("Connecting to your node…");
  device = new MeshDevice(runtime.transport);
  wireDevice(device);
  try {
    await configureNode(device);
  } catch (e) {
    return fail(e);
  }
  onConfigured();
}

let nodeLockHeld = false;
/** Takes this site's "node running" lock if no other tab has it. Kept until the page goes away. */
function holdNodeLock() {
  if (nodeLockHeld || !navigator.locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    navigator.locks
      .request("neighborhood-mesh-node", { ifAvailable: true }, (lock) => {
        if (!lock) return resolve(false);
        nodeLockHeld = true;
        resolve(true);
        return new Promise(() => {}); // never settles: the browser releases it when the tab closes
      })
      .catch(() => resolve(true)); // locks unavailable: carry on as before
  });
}

const DEVICE_CONFIGURED = 7; // DeviceStatusEnum.DeviceConfigured
const CONFIGURE_TIMEOUT_MS = 30000;

/**
 * Asks the node for its settings and resolves once the SDK has all of them. This waits
 * for the DeviceConfigured status, not for configure()'s own promise: nothing ever
 * acknowledges want_config_id, so that promise only settles on the SDK's 60-second
 * queue timeout, although the node answers in well under a second.
 */
function configureNode(dev) {
  return new Promise((resolve, reject) => {
    const unsubscribe = dev.events.onDeviceStatus.subscribe((status) => {
      if (status === DEVICE_CONFIGURED) settle(resolve);
    });
    const timer = setTimeout(
      () => settle(reject, new Error("The node didn't send its settings.")),
      CONFIGURE_TIMEOUT_MS,
    );
    function settle(fn, value) {
      clearTimeout(timer);
      unsubscribe();
      fn(value);
    }
    dev.configure().catch((e) => settle(reject, e));
  });
}

function fail(e) {
  if (state.unplugged) return; // the unplug banner already explains it
  console.error(e);
  runtime?.halt();
  const radioProblem =
    state.radio === "fail" || e?.name === "ExitStatus" || /could not open spi/i.test(String(e?.message ?? e));
  $("connectError").textContent = radioProblem
    ? "Couldn't start the radio on your LoRa stick. Unplug it, plug it back in, and try again. " +
      "If the Meshtastic app, meshtasticd or another tab is using the stick, close that first."
    : `Something went wrong: ${e?.message || e}`;
  $("connectError").hidden = false;
  setPill("Not connected", "err");
  showView("connect");
}

function wireDevice(d) {
  const ev = d.events;
  ev.onMyNodeInfo.subscribe((mi) => {
    state.myNum = mi.myNodeNum >>> 0;
    store = createStore(state.myNum);
    for (const p of early.splice(0)) onMessage(p);
  });
  ev.onNodeInfoPacket.subscribe((ni) =>
    upsertNode(ni.num, {
      user: ni.user,
      snr: ni.snr || undefined,
      lastHeard: ni.lastHeard ? ni.lastHeard * 1000 : undefined,
      hopsAway: ni.hopsAway,
    }),
  );
  // No lastHeard here: at sync the SDK re-sends every node's User as if it had just arrived.
  // Packets really heard set it below.
  ev.onUserPacket.subscribe((p) => upsertNode(p.from, { user: p.data }));
  ev.onMeshPacket.subscribe((mp) => {
    const from = mp.from >>> 0;
    if (from === state.myNum) return; // our own sends, echoed back by the SDK
    if (!heardOverTheAir(mp)) return; // the firmware replaying what it cached
    state.lastRx = Date.now();
    // Only packets we can read make someone a person on the mesh, the same rule as the firmware's
    // own node list, so the list doesn't lose people when the node restarts.
    if (!isDecoded(mp)) return void noteUnreadableDm(mp);
    upsertNode(from, {
      lastHeard: Date.now(),
      snr: mp.rxSnr || undefined,
      hopsAway: mp.hopStart ? mp.hopStart - mp.hopLimit : undefined,
    });
  });
  ev.onConfigPacket.subscribe((c) => {
    if (c.payloadVariant.case === "security") state.security = c.payloadVariant.value;
    if (c.payloadVariant.case === "device") state.device = c.payloadVariant.value;
    if (c.payloadVariant.case !== "lora") return;
    state.lora = c.payloadVariant.value;
    render();
  });
  ev.onChannelPacket.subscribe((ch) => {
    state.channels.set(ch.index, ch);
    render();
  });
  ev.onMessagePacket.subscribe(onMessage);
  ev.onMeshPacket.subscribe(noteTextPacket);
  ev.onMeshPacket.subscribe(noteTracePacket);
  ev.onTraceRoutePacket.subscribe(onTraceRoute);
}

function onConfigured() {
  if (!store) store = createStore(state.myNum ?? 0);
  requestPersistentStorage();
  const me = myUser();
  if (!state.lora || state.lora.region === 0) return showSetup();
  const pending = settings.pendingOwner;
  if (pending) {
    delete settings.pendingOwner;
    saveSettings();
    if (me?.longName !== pending.longName || me?.shortName !== pending.shortName)
      return saveOwner(pending, "Finishing setup…");
  }
  if (!settings.setupDone && isDefaultName(me?.longName)) return showSetup();
  showApp();
  // Once per browser, a node still on the firmware's 3 hours moves to this app's default. That's
  // unset (0), or 3 hours written by this app's role change before the setting existed. After
  // that the choice in Settings stands, 3 hours included. A factory reset clears the flag.
  if (state.device && !settings.announceDefaulted) {
    const secs = state.device.nodeInfoBroadcastSecs;
    if (!secs || secs === FIRMWARE_ANNOUNCE_SECS) applyAnnounce(DEFAULT_ANNOUNCE_SECS, { quiet: true });
    settings.announceDefaulted = true;
    saveSettings();
  }
  if (settings.announce) {
    delete settings.announce;
    saveSettings();
    setTimeout(announceSelf, 2000);
  }
  if (settings.pendingPreset != null) {
    const want = settings.pendingPreset;
    delete settings.pendingPreset;
    saveSettings();
    toast(
      state.lora.usePreset && state.lora.modemPreset === want
        ? `Now using ${presetLabel(want)}.`
        : `The firmware didn't accept ${presetLabel(want)} for this region.`,
    );
  }
  if (settings.pendingRole != null) {
    const want = settings.pendingRole;
    delete settings.pendingRole;
    saveSettings();
    toast(state.device?.role === want ? `Role set to ${roleLabel(want)}.` : `The firmware didn't accept the ${roleLabel(want)} role.`);
  }
}

function showApp() {
  showBanner("");
  if (isNarrow()) $("appView").dataset.pane = "list";
  showView("app");
  if (isViewing(state.active)) store.markRead(state.active);
  updateTitle();
}

/** Sends a new name. The firmware saves it and restarts; the runtime reloads the page. */
function saveOwner(owner, title = "Saving your name…") {
  showBoot(title, "Your node restarts for a few seconds to save it.");
  setPill("Restarting…", "busy");
  announceAfterRestart();
  device.setOwner(owner).catch(() => {}); // the node restarts before it answers
  // If nothing actually changed the firmware won't restart; don't wait forever.
  setTimeout(() => state.phase === "boot" && showApp(), 20000);
}

// --- First-run setup --------------------------------------------------------------------
let shortTouched = false;

function showSetup() {
  const me = myUser();
  const named = me && !isDefaultName(me.longName);
  $("setupLong").value = named ? me.longName : "";
  $("setupShort").value = named ? me.shortName : "";
  shortTouched = named;
  fillRegions($("setupRegion"), regionKey(state.lora?.region) ?? DEFAULT_REGION);
  $("setupError").hidden = true;
  setPill("Setup needed", "warn");
  showView("setup");
  $("setupLong").focus();
}

function setupError(text) {
  $("setupError").textContent = text;
  $("setupError").hidden = false;
}

/** Sets the radio region; returns null on success, or what went wrong. */
async function applyRegion(code) {
  try {
    const rc = await runtime.setRegion(code);
    return rc === 0 ? null : "The firmware rejected that region.";
  } catch (e) {
    console.error(e);
    return `Couldn't set the region: ${e?.message || e}`;
  }
}

function readOwner(longInput, shortInput) {
  const longName = clampBytes(longInput.value.trim(), MAX_LONG_NAME_BYTES);
  const shortName = clampBytes(shortInput.value.trim() || suggestShortName(longName), MAX_SHORT_NAME_BYTES);
  return longName && shortName ? { longName, shortName } : null;
}

async function submitSetup(e) {
  e.preventDefault();
  const owner = readOwner($("setupLong"), $("setupShort"));
  if (!owner) return setupError("Enter a name, and a short name of up to 4 characters.");
  const key = $("setupRegion").value;
  const code = REGION_CODES[key];
  const me = myUser();
  const nameChanged = me?.longName !== owner.longName || me?.shortName !== owner.shortName;
  const wasUnset = !state.lora || state.lora.region === 0;
  settings.setupDone = true;

  if (wasUnset || state.lora.region !== code) {
    showBoot("Saving your settings…", "Setting the radio region.");
    const problem = await applyRegion(code);
    if (problem) {
      showSetup();
      return setupError(problem);
    }
    if (wasUnset) {
      // A new node: start it on this app's preset rather than the firmware's. Not worth
      // failing setup over; the preset can still be changed in Settings.
      const rc = await runtime.setModemPreset(DEFAULT_MODEM_PRESET).catch((e) => e);
      if (rc !== 0) console.warn("Couldn't set the default modem preset:", rc);
      // The first region gives the node its encryption key, and with it a new node
      // number. Restart so the SDK and everything else pick that up; the name is
      // applied after the restart.
      if (nameChanged) settings.pendingOwner = owner;
      saveSettings();
      showBoot("Saving your settings…", "Your node restarts to finish setup.");
      await runtime.stop();
      return location.reload();
    }
    state.lora = { ...state.lora, region: code };
  }
  saveSettings();
  if (nameChanged) saveOwner(owner, "Saving your settings…");
  else showApp();
}

// --- Nodes and messages ---------------------------------------------------------------------
const myUser = () => state.nodes.get(state.myNum)?.user;
const nodeName = (num) => state.nodes.get(num >>> 0)?.user?.longName || nodeId(num);
const hasKey = (num) => state.nodes.get(num >>> 0)?.user?.publicKey?.length === 32;

function upsertNode(num, patch) {
  num >>>= 0;
  if (num === BROADCAST || num === 0) return;
  const n = state.nodes.get(num) ?? { num };
  for (const [k, v] of Object.entries(patch)) {
    if (v == null) continue;
    if (k === "lastHeard" && n.lastHeard > v) continue;
    n[k] = v;
  }
  state.nodes.set(num, n);
  render();
}

let lastTextPacket = null; // the reaction fields of the latest text packet, from the raw event

/** Keeps a text packet's reaction fields for onMessage: the SDK's message event leaves them out. */
function noteTextPacket(mp) {
  const meta = textPacketMeta(mp);
  if (meta) lastTextPacket = meta;
}

function onMessage(p) {
  // Read now: the next text packet replaces them.
  const meta = p.meta !== undefined ? p.meta : lastTextPacket?.id === p.id >>> 0 ? lastTextPacket : null;
  if (!store) return void early.push({ ...p, meta });
  const from = p.from >>> 0;
  const to = p.to >>> 0;
  const mine = from === state.myNum;
  const key = convKeyFor({ from, to, channel: p.channel }, state.myNum);
  if (isReaction(meta)) return onReaction(key, p, meta.replyId, mine);
  const msg = { id: p.id >>> 0, from, to, ch: p.channel, text: p.data, ts: Date.now(), mine };
  if (meta?.replyId) msg.replyTo = meta.replyId; // a reply: Meshtastic apps quote the message it answers
  if (mine) {
    msg.status = "sending";
    const original = resends.get(resendKey(key, p.data));
    if (original !== undefined) {
      resends.delete(resendKey(key, p.data));
      store.updateMine(key, original, { id: msg.id, status: "sending", note: undefined });
      return render();
    }
  }
  addMessage(key, msg);
}

/** Shows a reaction under the message it answers, or as a note when that message isn't here. */
function onReaction(key, p, messageId, mine) {
  const from = p.from >>> 0;
  const emoji = reactionText(p.data);
  const r = { id: p.id >>> 0, from, emoji, ts: Date.now() };
  if (mine) Object.assign(r, { mine: true, status: "sending" });
  const added = store.react(key, messageId, r);
  if (added === null)
    return addMessage(key, { id: r.id, from, to: p.to >>> 0, ch: p.channel, text: emoji, ts: r.ts, mine, reactionTo: messageId });
  if (added) render();
}

/** Sends a reaction to a message. Each emoji once per person: a second one changes nothing. */
async function react(key, messageId, emoji) {
  if (!device || state.phase !== "app") return toast("The node isn't connected.");
  const m = store.messages(key).findLast((x) => x.id === messageId && x.reactionTo == null && !x.unreadable);
  if (!m || m.reactions?.some((r) => r.mine && r.emoji === emoji)) return;
  const { kind, num } = parseConvKey(key);
  try {
    // As with a message, the SDK echoes it first (onMessage shows it, sending), then settles
    // when the mesh acknowledges it or answers with a routing error.
    const id = await device.sendText(emoji, kind === "ch" ? "broadcast" : num, true, kind === "ch" ? num : 0, messageId, 1);
    store.updateMyReaction(key, messageId, id >>> 0, { status: "sent" });
  } catch (err) {
    if (err && typeof err === "object" && "id" in err) store.updateMyReaction(key, messageId, err.id >>> 0, null);
    toast(`Couldn't send your reaction: ${routingReason(err)}`);
  }
  render();
}

// The reaction picker: one popover, outside the message list (which is rebuilt as packets
// arrive), placed by the message's react button.
let pickFor = null; // { key, id } of the message it's open for
let pickClosed = { key: null, id: null, at: 0 }; // so a click on the same button closes it

function openReactPicker(anchor, key, id) {
  const p = $("reactPicker");
  // Clicking the button that opened it first closes it (light dismiss); don't reopen.
  if (pickClosed.key === key && pickClosed.id === id && Date.now() - pickClosed.at < 300) return;
  pickFor = { key, id };
  if (!p.matches(":popover-open")) p.showPopover();
  const a = anchor.getBoundingClientRect();
  const r = p.getBoundingClientRect();
  const pane = $("messages").getBoundingClientRect(); // stay over the chat, not the sidebar
  const left = Math.min(Math.max(pane.left + 8, a.left + a.width / 2 - r.width / 2), pane.right - r.width - 8);
  const top = a.top - r.height - 6 >= 8 ? a.top - r.height - 6 : a.bottom + 6;
  p.style.left = `${left}px`;
  p.style.top = `${top}px`;
  p.querySelector("button")?.focus();
}

function pickReaction(emoji) {
  const t = pickFor;
  $("reactPicker").hidePopover();
  if (t) react(t.key, t.id, emoji);
}

/** Leaves a note in the conversation when a direct message to us arrives that we can't read. */
function noteUnreadableDm(mp) {
  const from = mp.from >>> 0;
  const reason = unreadableDmReason(mp, state.myNum, hasKey(from));
  if (!reason || !store) return;
  const msg = { id: mp.id >>> 0, from, to: state.myNum, ts: Date.now(), mine: false, unreadable: reason };
  addMessage(convKeyFor(msg, state.myNum), msg);
}

function addMessage(key, msg) {
  if (!store.add(key, msg)) return;
  if (isViewing(key)) store.markRead(key);
  updateTitle();
  render();
}

function isViewing(key) {
  return (
    state.phase === "app" &&
    !document.hidden &&
    state.active === key &&
    (!isNarrow() || $("appView").dataset.pane === "chat")
  );
}

function openConv(key) {
  if (replyingTo?.key !== key) replyingTo = null;
  state.active = key;
  $("appView").dataset.pane = "chat";
  store.markRead(key);
  updateTitle();
  render();
  if (!isNarrow()) $("msgInput").focus();
}

async function sendMessage(e) {
  e.preventDefault();
  const text = $("msgInput").value.trim();
  if (!text || !device) return;
  if (byteLength(text) > MAX_TEXT_BYTES) return toast("That message is too long. Try splitting it in two.");
  $("msgInput").value = "";
  updateByteCount();
  const key = state.active;
  const replyId = replyingTo?.key === key ? replyingTo.id : 0;
  clearReply();
  await deliver(key, text, false, replyId);
}

// --- Replying to a message ---------------------------------------------------------------------
let replyingTo = null; // { key, id, from, text } of the message the composer answers

function startReply(key, m) {
  replyingTo = { key, id: m.id, from: m.from, text: m.text };
  renderReplyBar();
  $("msgInput").focus();
}

function clearReply() {
  replyingTo = null;
  renderReplyBar();
}

function renderReplyBar() {
  const r = replyingTo?.key === state.active ? replyingTo : null;
  $("replyBar").hidden = !r;
  if (!r) return;
  $("replyWho").textContent = r.from === state.myNum ? "Replying to yourself" : `Replying to ${nodeName(r.from)}`;
  // In a channel the reply goes to everyone there, like any message; only the quote points at them.
  $("replyWhere").hidden = !r.key.startsWith("ch:");
  $("replyText").textContent = r.text;
}

let flashMsg = null; // { id, from, until }: the message a quote was clicked to show

/** Scrolls to the message a reply quotes and highlights it for a moment. */
function showQuoted(orig) {
  const target = $("messages").querySelector(`[data-msg="${orig.id}:${orig.from}"]`);
  if (!target) return;
  target.scrollIntoView({ block: "center" }); // not smooth: the list may be rebuilt while it runs
  flashMsg = { id: orig.id, from: orig.from, until: Date.now() + 1600 };
  render();
  setTimeout(render, 1700);
}

// --- Picking a node by name or ID ------------------------------------------------------------
/** The nodes heard, as resolveRecipient takes them. */
const knownNodes = () =>
  [...state.nodes.values()].map((n) => ({ num: n.num, longName: n.user?.longName, shortName: n.user?.shortName }));

/** Fills a "name or node ID" field's suggestions: everyone heard, most recently first, with how far and when. */
function fillNodeSuggestions(list) {
  const nodes = [...state.nodes.values()]
    .filter((n) => n.num !== state.myNum)
    .sort((a, b) => (b.lastHeard || 0) - (a.lastHeard || 0));
  list.replaceChildren(
    ...nodes.map((n) => {
      const about = [hopsLabel(n.hopsAway), n.lastHeard ? relTime(n.lastHeard) : ""].filter(Boolean).join(" · ");
      return el("option", { value: recipientLabel(n.num, n.user?.longName), label: about || null });
    }),
  );
}

// --- New direct message ----------------------------------------------------------------------
function openNewDm() {
  if (!device) return;
  fillNodeSuggestions($("dmToList"));
  $("dmTo").value = "";
  $("dmText").value = "";
  $("dmError").hidden = true;
  $("dmDlg").showModal();
  $("dmTo").focus();
}

function dmError(text, field) {
  $("dmError").textContent = text;
  $("dmError").hidden = false;
  field?.focus();
}

async function submitNewDm(e) {
  e.preventDefault();
  const to = resolveRecipient($("dmTo").value, knownNodes(), state.myNum);
  if (to.error) return dmError(to.error, $("dmTo"));
  const text = $("dmText").value.trim();
  if (!text) return dmError("Write a message.", $("dmText"));
  if (byteLength(text) > MAX_TEXT_BYTES) return dmError("That message is too long. Try splitting it in two.", $("dmText"));
  if (!device) return dmError("The node isn't connected.");
  $("dmDlg").close();
  const key = `dm:${to.num}`;
  openConv(key);
  await deliver(key, text);
}

const KEY_RETRY_DELAY_MS = 8000;
// Resends in flight: "<conv key>\n<text>" -> id of the bubble being resent, so the
// resend's echo updates that bubble instead of adding a second one (see onMessage).
const resends = new Map();
const resendKey = (key, text) => `${key}\n${text}`;

async function deliver(key, text, isRetry = false, replyId = 0) {
  const { kind, num } = parseConvKey(key);
  try {
    // The SDK echoes the packet back first (onMessage adds it as "sending"), then
    // resolves when the mesh acknowledges it or rejects with a routing error.
    const dest = kind === "ch" ? "broadcast" : num;
    const id = await device.sendText(text, dest, true, kind === "ch" ? num : 0, replyId || undefined);
    store.updateMine(key, id >>> 0, { status: "delivered", note: undefined });
  } catch (err) {
    if (!(err && typeof err === "object" && "id" in err)) {
      toast(`Couldn't send: ${routingReason(err)}`);
    } else if (kind === "dm" && err.error === PKI_UNKNOWN_PUBKEY && !isRetry) {
      // They don't have our public key yet. On this NAK the firmware sends our NodeInfo
      // straight to them (ReliableRouter: "PKI decrypt failure, send a NodeInfo"), so
      // give that a few seconds to arrive and send once more.
      const id = err.id >>> 0;
      store.updateMine(key, id, { status: "sending", note: "Sharing keys…" });
      render();
      await new Promise((r) => setTimeout(r, KEY_RETRY_DELAY_MS));
      if (!device || state.phase !== "app") {
        store.updateMine(key, id, { status: "unknown", note: undefined });
      } else {
        resends.set(resendKey(key, text), id);
        return deliver(key, text, true, replyId);
      }
    } else {
      store.updateMine(key, err.id >>> 0, { status: "failed", reason: routingReason(err), note: undefined });
    }
  }
  render();
}

/**
 * Broadcasts our NodeInfo (name and public key) now. The firmware throttles its own
 * NodeInfo to one per 10 minutes, and the throttle is saved to disk, so after a change
 * that restarts the node (a new preset, name or region) it can stay silent for hours,
 * even refusing direct requests, on a frequency where nobody has its key yet.
 */
function announceSelf() {
  const me = myUser();
  if (!device || me?.publicKey?.length !== 32) return;
  if (state.device?.role === ROLE.CLIENT_HIDDEN) return; // the role's point is not to announce
  device
    .sendPacket(encodeUser(me), PORTNUM_NODEINFO, "broadcast", 0, false, false)
    .catch(() => {}); // broadcasts get no ack; the SDK gives up on it after a minute
}

/** Announces us once the node is back up from the restart that's about to happen. */
function announceAfterRestart() {
  settings.announce = true;
  saveSettings();
}

function updateByteCount() {
  const n = byteLength($("msgInput").value);
  const bc = $("byteCount");
  bc.hidden = n < MAX_TEXT_BYTES - 50;
  bc.textContent = `${n}/${MAX_TEXT_BYTES}`;
  bc.classList.toggle("over", n > MAX_TEXT_BYTES);
}

function updateTitle() {
  const n = store ? store.convKeys().reduce((sum, k) => sum + store.unread(k), 0) : 0;
  document.title = n ? `(${n}) ${APP_NAME}` : APP_NAME;
}

// --- Rendering ---------------------------------------------------------------------------------
let renderQueued = false;
function render() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderStatus();
    if (state.phase !== "app" || !store) return;
    renderDms();
    renderChannels();
    renderPeople();
    renderChat();
  });
}

function renderStatus() {
  const me = myUser();
  $("meChip").hidden = state.phase !== "app" || state.myNum == null;
  $("meChip").textContent = `${me?.longName ?? "You"} · ${nodeId(state.myNum ?? 0)}`;
  if (state.phase !== "app") return;
  if (state.unplugged) return setPill("Unplugged", "err");
  if (state.radio === "fail") return setPill("Radio problem", "err");
  if (!state.lora || state.lora.region === 0) return setPill("Region not set", "warn");
  if (state.lora.txEnabled === false) return setPill("Transmit off", "warn", "This node can listen but not send.");
  setPill(
    "Online",
    "ok",
    state.lastRx ? `Last heard from the mesh ${relTime(state.lastRx)}` : "Listening; nothing heard yet",
  );
}

function convInfo(key) {
  const { kind, num } = parseConvKey(key);
  if (kind === "ch") {
    const ch = state.channels.get(num) ?? { index: num };
    const name = channelName(ch, state.lora?.modemPreset);
    return {
      channel: true,
      title: num === 0 ? `Everyone · ${name}` : name,
      sub: isPublicPsk(ch.settings?.psk)
        ? "Public channel: anyone on this frequency can read it"
        : "Private channel: only people with its key can read it",
    };
  }
  return {
    channel: false,
    title: nodeName(num),
    sub: hasKey(num) ? "Private: end-to-end encrypted" : "Their encryption key hasn't been received yet",
  };
}

/** Direct-message conversations, most recent first. One just opened and still empty goes on top. */
function dmKeys() {
  const dm = store.convKeys().filter((k) => k.startsWith("dm:"));
  if (state.active.startsWith("dm:") && !dm.includes(state.active)) dm.push(state.active);
  const lastTs = (k) => store.lastMessage(k)?.ts ?? Number.MAX_SAFE_INTEGER;
  return dm.sort((a, b) => lastTs(b) - lastTs(a));
}

function avatarFor(num) {
  const label = state.nodes.get(num >>> 0)?.user?.shortName || (num >>> 0).toString(16).slice(-4);
  return el("span", { class: "avatar", style: `--avatar: hsl(${(num * 47) % 360} 45% 42%)`, text: label });
}

function listItem({ current, onclick, avatar, title, sub, meta = [] }) {
  return el(
    "li",
    {},
    el(
      "button",
      { type: "button", "aria-current": current ? "true" : "false", onclick },
      avatar,
      el("span", { class: "item-text" }, el("div", { class: "item-title", text: title }), el("div", { class: "item-sub", text: sub })),
      el("span", { class: "item-meta" }, ...meta),
    ),
  );
}

/** A list row's second line and right side for a conversation: its last message, the time and the unread count. */
function lastMessageSummary(key, whenEmpty) {
  const last = store.lastMessage(key);
  const unread = store.unread(key);
  const who = last ? (last.mine ? "You: " : key.startsWith("ch:") ? `${nodeName(last.from)}: ` : "") : "";
  const what = !last
    ? whenEmpty
    : last.unreadable
      ? who + "Couldn't read a message"
      : last.reactionTo != null
        ? `${whoText(last.from)} reacted ${last.text}`
        : who + last.text;
  return {
    sub: what,
    meta: [last ? el("span", { text: listTime(last.ts) }) : null, unread ? el("span", { class: "badge", text: String(unread) }) : null],
  };
}

function renderDms() {
  const keys = dmKeys();
  $("dmEmpty").hidden = keys.length > 0;
  $("dmList").replaceChildren(
    ...keys.map((key) =>
      listItem({
        current: key === state.active,
        onclick: () => openConv(key),
        avatar: avatarFor(parseConvKey(key).num),
        title: convInfo(key).title,
        ...lastMessageSummary(key, "Say hello"),
      }),
    ),
  );
}

// --- Channels -----------------------------------------------------------------------------------
const enabledChannels = () =>
  [...state.channels.values()].filter((c) => c.role !== CHANNEL_ROLE.DISABLED).sort((a, b) => a.index - b.index);
const displayName = (ch) => channelName(ch, state.lora?.modemPreset);

function renderChannels() {
  const list = enabledChannels();
  if (!list.length) list.push({ index: 0, role: CHANNEL_ROLE.PRIMARY, settings: { psk: Uint8Array.of(1) } }); // before config arrives
  $("channelList").replaceChildren(
    ...list.map((ch) =>
      listItem({
        current: state.active === `ch:${ch.index}`,
        onclick: () => openConv(`ch:${ch.index}`),
        avatar: el("span", { class: "avatar channel", text: "#" }),
        title: displayName(ch),
        ...lastMessageSummary(`ch:${ch.index}`, "No messages yet"),
      }),
    ),
  );
  $("addChannelBtn").disabled = freeChannelIndex(state.channels) < 0;
}

function openAddChannel() {
  if (!device) return;
  if (freeChannelIndex(state.channels) < 0) return toast("All 8 channel slots are in use. Remove one first.");
  $("chName").value = "";
  $("chKey").value = "";
  setKeyKind("key");
  $("chError").hidden = true;
  $("chSaveBtn").disabled = false;
  $("chSaveBtn").textContent = "Add channel";
  $("channelDlg").showModal();
  $("chName").focus();
}

function channelError(msg) {
  $("chError").textContent = msg;
  $("chError").hidden = false;
}

/** Sends a Channel to our node and waits for it to say it took it. */
async function writeChannel(channel) {
  const answer = device.setChannel(channel);
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("The node didn't answer.")), 15000));
  await Promise.race([answer, timeout]);
  // Read it back so the list shows what the firmware actually stored.
  device.getChannel(channel.index).catch(() => {});
}

async function submitAddChannel(e) {
  e.preventDefault();
  const name = $("chName").value.trim();
  const problem = checkChannelName(name, enabledChannels().map(displayName));
  if (problem) return channelError(problem);
  let psk;
  if (keyKind() === "password") {
    const password = $("chKey").value;
    const bad = checkChannelPassword(password);
    if (bad) return channelError(bad);
    psk = await passwordToKey(password);
  } else {
    try {
      psk = parseChannelKey($("chKey").value);
    } catch (err) {
      return channelError(err.message);
    }
  }
  const index = freeChannelIndex(state.channels);
  if (index < 0) return channelError("All 8 channel slots are in use. Remove one first.");
  const channel = { index, role: CHANNEL_ROLE.SECONDARY, settings: { name, psk } };
  $("chError").hidden = true;
  $("chSaveBtn").disabled = true;
  $("chSaveBtn").textContent = "Adding…";
  try {
    await writeChannel(channel);
  } catch (err) {
    $("chSaveBtn").disabled = false;
    $("chSaveBtn").textContent = "Add channel";
    return channelError(`Couldn't add the channel: ${routingReason(err)}`);
  }
  state.channels.set(index, channel);
  store?.forget(`ch:${index}`); // a slot can be reused: don't show an old channel's messages
  $("channelDlg").close();
  toast(`Added channel ${name}.`);
  openConv(`ch:${index}`);
}

const weakKeyText = (psk) =>
  `This key is only ${psk.length} bytes. Meshtastic pads it with zeros, so it works, but it's easy to guess: ` +
  "treat this channel as readable by anyone nearby who tries.";

const KEY_KIND_HELP = {
  key:
    "Paste the key from whoever set up the channel, as the Meshtastic app shows it (base64). " +
    "AQ== is Meshtastic's public default key.",
  password:
    "For radios that join a channel by typing a password. They turn the password into the channel's key, and " +
    "this does the same, so type it exactly as on those radios (capitals and spaces count). Anyone who guesses " +
    "the password can read the channel, so a long one is safer.",
};

const keyKind = () => document.querySelector('input[name="chKeyKind"]:checked').value;

function setKeyKind(kind) {
  document.querySelector(`input[name="chKeyKind"][value="${kind}"]`).checked = true;
  onKeyKindChanged();
}

function onKeyKindChanged() {
  const password = keyKind() === "password";
  $("chKey").placeholder = password ? "The channel's password" : "Paste the channel's key";
  $("chKeyHelp").textContent = KEY_KIND_HELP[keyKind()];
  checkKeyAsTyped();
}

/** As the key is typed: say if it's weak. Errors wait for Add, so half-typed keys aren't flagged. */
function checkKeyAsTyped() {
  $("chError").hidden = true;
  let psk = null;
  if (keyKind() === "key") {
    try {
      psk = parseChannelKey($("chKey").value);
    } catch {}
  }
  $("chKeyWarn").hidden = !isWeakKey(psk);
  if (isWeakKey(psk))
    $("chKeyWarn").textContent = `${weakKeyText(psk)} If what you have is a password, choose Password above instead.`;
}

let infoChannelIndex = null;

function openChannelInfo() {
  const { kind, num } = parseConvKey(state.active);
  if (kind !== "ch") return;
  const ch = state.channels.get(num) ?? { index: num, settings: {} };
  const psk = ch.settings?.psk;
  infoChannelIndex = num;
  $("chInfoTitle").textContent = displayName(ch);
  $("chInfoSub").textContent =
    num === 0
      ? "Channel 0, your primary channel. Your node also uses it for its own announcements."
      : `Channel ${num}.`;
  $("chInfoKey").textContent = channelKeyText(psk);
  $("chInfoKeyNote").textContent = isPublicPsk(psk)
    ? "This is a public key that every Meshtastic radio knows, so anyone in range can read this channel."
    : isWeakKey(psk)
      ? weakKeyText(psk)
      : "Share this key only with people who should be in the channel. Anyone with it can read and send messages here.";
  $("copyChannelKeyBtn").disabled = !psk?.length;
  $("removeChannelBtn").hidden = num === 0;
  $("removeChannelBtn").disabled = false;
  $("removeChannelBtn").textContent = "Remove channel";
  $("channelInfoDlg").showModal();
}

async function removeChannel() {
  const index = infoChannelIndex;
  if (!index) return; // never the primary
  const btn = $("removeChannelBtn");
  // The first click asks; the second removes.
  if (btn.dataset.confirm !== "1") {
    btn.dataset.confirm = "1";
    btn.textContent = "Yes, remove it";
    $("chRemoveNote").hidden = false;
    return;
  }
  delete btn.dataset.confirm;
  btn.disabled = true;
  btn.textContent = "Removing…";
  try {
    await writeChannel({ index, role: CHANNEL_ROLE.DISABLED, settings: {} });
  } catch (err) {
    btn.disabled = false;
    btn.textContent = "Remove channel";
    return toast(`Couldn't remove the channel: ${routingReason(err)}`);
  }
  const name = displayName(state.channels.get(index) ?? { index });
  state.channels.set(index, { index, role: CHANNEL_ROLE.DISABLED, settings: {} });
  store?.forget(`ch:${index}`);
  $("channelInfoDlg").close();
  if (state.active === `ch:${index}`) openConv("ch:0");
  else render();
  toast(`Removed channel ${name}.`);
}

// --- Direct message details --------------------------------------------------------------------
let infoDmKey = null;

/** When and how a node was last heard, for lists and details. */
const heardText = (n) =>
  [n.lastHeard ? relTime(n.lastHeard) : "", hopsLabel(n.hopsAway), n.snr ? `SNR ${n.snr.toFixed(1)} dB` : ""]
    .filter(Boolean)
    .join(" · ");

function openDmInfo() {
  const { kind, num } = parseConvKey(state.active);
  if (kind !== "dm") return;
  infoDmKey = state.active;
  const n = state.nodes.get(num) ?? { num };
  const name = nodeName(num);
  $("dmInfoTitle").textContent = name;
  // The ID goes under a name; with no name it's already the title.
  const sub = [n.user?.longName ? nodeId(num) : "", n.user?.shortName ? `short name ${n.user.shortName}` : ""]
    .filter(Boolean)
    .join(" · ");
  $("dmInfoSub").textContent = sub;
  $("dmInfoSub").hidden = !sub;
  const heard = heardText(n);
  $("dmInfoHeard").textContent = heard ? `Last heard ${heard}` : "This node hasn't heard them yet.";
  const key = keyText(n.user?.publicKey);
  $("dmInfoKey").textContent = key ?? "Not received yet";
  $("dmInfoKey").classList.toggle("missing", !key);
  $("dmInfoKeyNote").textContent = key
    ? "Direct messages with them are end-to-end encrypted with this key: only their radio can read what you send."
    : "Their radio sends its key when it announces itself. Until then, your node can't send them direct messages.";
  $("dmDeleteNote").textContent = `Delete this conversation? Its messages are removed from this browser. ${name} keeps their copy.`;
  const btn = $("deleteDmBtn");
  btn.hidden = !store.messages(infoDmKey).length;
  btn.textContent = "Delete conversation";
  $("dmInfoDlg").showModal();
}

function deleteDm() {
  const key = infoDmKey;
  if (!key) return;
  const btn = $("deleteDmBtn");
  // The first click asks; the second deletes.
  if (btn.dataset.confirm !== "1") {
    btn.dataset.confirm = "1";
    btn.textContent = "Yes, delete it";
    $("dmDeleteNote").hidden = false;
    return;
  }
  store.forget(key);
  $("dmInfoDlg").close();
  toast(`Deleted your conversation with ${nodeName(parseConvKey(key).num)}.`);
  if (state.active === key && !isNarrow()) return openConv("ch:0");
  if (state.active === key) {
    state.active = "ch:0";
    $("appView").dataset.pane = "list"; // back to the list, not into another chat
  }
  updateTitle();
  render();
}

function renderPeople() {
  const people = [...state.nodes.values()]
    .filter((n) => n.num !== state.myNum)
    .sort((a, b) => (b.lastHeard || 0) - (a.lastHeard || 0));
  $("peopleCount").textContent = people.length ? `(${people.length})` : "";
  $("peopleEmpty").hidden = people.length > 0;
  $("peopleList").replaceChildren(
    ...people.map((n) =>
      listItem({
        current: state.active === `dm:${n.num}`,
        onclick: () => openConv(`dm:${n.num}`),
        avatar: avatarFor(n.num),
        title: nodeName(n.num) + (hasKey(n.num) ? " 🔒" : ""),
        // No time when the firmware didn't record one (nodes saved before it trusted its clock).
        sub: heardText(n) || "No details yet",
      }),
    ),
  );
}

function renderChat() {
  const key = state.active;
  const info = convInfo(key);
  $("chatTitle").textContent = info.title;
  $("chatSub").textContent = info.sub;
  const what = info.channel ? "Channel details" : "Conversation details";
  $("infoBtn").setAttribute("aria-label", what);
  $("infoBtn").title = what;
  const box = $("messages");
  const stickToBottom = box.dataset.conv !== key || box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const msgs = store.messages(key);
  const out = [];
  let lastDay = "";
  for (const m of msgs) {
    const day = new Date(m.ts).toDateString();
    if (day !== lastDay) out.push(el("div", { class: "day", text: dayLabel(m.ts) }));
    lastDay = day;
    out.push(messageEl(m, key, info.channel));
  }
  if (!msgs.length)
    out.push(
      el("p", {
        class: "empty",
        text: info.channel
          ? "No messages here yet. Messages on this channel go to everyone in range."
          : `Messages here go only to ${info.title}.`,
      }),
    );
  box.replaceChildren(...out);
  box.dataset.conv = key;
  renderReplyBar();
  if (stickToBottom) box.scrollTop = box.scrollHeight;
}

const REPLY_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5V20"/></svg>';
const SMILEY_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14a4.5 4.5 0 0 0 7 0"/><path d="M9.5 9.5v.01M14.5 9.5v.01"/></svg>';
let selectedMsg = null; // on a touch screen, the message tapped to show its react button

function selectOnTouch(sel) {
  if (!matchMedia("(hover: none)").matches) return;
  selectedMsg = selectedMsg === sel ? null : sel;
  render();
}

function messageEl(m, key, isChannel) {
  if (m.unreadable) return el("div", { class: "msg-note", text: `${clockTime(m.ts)} · ${unreadableNote(m.unreadable)}` });
  if (m.reactionTo != null)
    return el("div", { class: "msg-note", text: `${clockTime(m.ts)} · ${whoText(m.from)} reacted ${m.text} to a message you don't have` });
  const meta = [clockTime(m.ts)];
  let failed = false;
  if (m.mine) {
    if (m.status === "sending") meta.push(m.note || "Sending…");
    else if (m.status === "delivered") meta.push(isChannel ? "Sent ✓" : "Delivered ✓");
    else if (m.status === "unknown") meta.push("Not confirmed");
    else if (m.status === "failed") {
      meta.push(`Not delivered: ${m.reason}`);
      failed = true;
    }
  }
  const sel = `${key}:${m.id}:${m.from}`;
  let actions = null;
  if (!failed) {
    const replyBtn = el("button", {
      type: "button",
      class: "icon-btn msg-action",
      "aria-label": "Reply",
      title: "Reply",
      onclick: () => startReply(key, m),
    });
    replyBtn.innerHTML = REPLY_SVG;
    const reactBtn = el("button", {
      type: "button",
      class: "icon-btn msg-action",
      "aria-label": "React",
      title: "React",
      onclick: (e) => openReactPicker(e.currentTarget, key, m.id),
    });
    reactBtn.innerHTML = SMILEY_SVG;
    actions = el("span", { class: "msg-actions" }, replyBtn, reactBtn);
  }
  const flashing = flashMsg && flashMsg.id === m.id && flashMsg.from === m.from && Date.now() < flashMsg.until;
  return el(
    "div",
    {
      class: `msg${m.mine ? " mine" : ""}${selectedMsg === sel ? " selected" : ""}${flashing ? " flash" : ""}`,
      "data-msg": `${m.id}:${m.from}`,
    },
    !m.mine && isChannel ? el("span", { class: "msg-from", text: nodeName(m.from) }) : null,
    el(
      "div",
      { class: "msg-row" },
      // A reply carries its quote inside the bubble, above its own text.
      el(
        "div",
        { class: m.replyTo != null ? "bubble has-quote" : "bubble", onclick: () => selectOnTouch(sel) },
        quoteEl(key, m),
        el("span", { class: "bubble-text", text: m.text }),
      ),
      actions,
    ),
    reactionsEl(key, m),
    el("span", { class: failed ? "msg-meta failed" : "msg-meta", text: meta.join(" · ") }),
  );
}

/** At the top of a reply's bubble: who and what it answers, as a button that shows that message. */
function quoteEl(key, m) {
  if (m.replyTo == null) return null;
  const orig = store.find(key, m.replyTo);
  if (!orig) return el("span", { class: "msg-quote missing", text: "Replying to a message you don't have" });
  return el(
    "button",
    {
      type: "button",
      class: "msg-quote",
      title: "Show this message",
      onclick: (e) => {
        e.stopPropagation(); // not also a tap on the bubble
        showQuoted(orig);
      },
    },
    el("span", { class: "quote-who", text: whoText(orig.from) }),
    el("span", { class: "quote-text", text: orig.text }),
  );
}

/** The reactions under a message: one chip per emoji, with how many people sent it. */
function reactionsEl(key, m) {
  const groups = groupReactions(m.reactions);
  if (!groups.length) return null;
  return el(
    "div",
    { class: "reactions" },
    ...groups.map((g) => {
      const who = joinNames(g.from.map(whoText));
      return el(
        "button",
        {
          type: "button",
          class: `reaction${g.mine ? " mine" : ""}${g.sending ? " sending" : ""}`,
          "aria-pressed": g.mine ? "true" : "false",
          "aria-label": `${g.emoji} from ${who}${g.mine ? "" : ". Add yours"}`,
          title: g.mine ? `${who} reacted ${g.emoji}` : `${who} reacted ${g.emoji}. Click to add yours.`,
          onclick: g.mine ? null : () => react(key, m.id, g.emoji),
        },
        el("span", { class: "reaction-emoji", text: g.emoji }),
        el("span", { class: "reaction-count", text: String(g.from.length) }),
      );
    }),
  );
}

const clockTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function listTime(ts) {
  const d = new Date(ts);
  return d.toDateString() === new Date().toDateString() ? clockTime(ts) : d.toLocaleDateString([], { month: "short", day: "numeric" });
}
function dayLabel(ts) {
  const d = new Date(ts).toDateString();
  if (d === new Date().toDateString()) return "Today";
  if (d === new Date(Date.now() - 864e5).toDateString()) return "Yesterday";
  return new Date(ts).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
}

// --- Radio panel -------------------------------------------------------------------------------
const RECENT_MS = 15 * 60e3;
const CRC_ERROR = -7; // RADIOLIB_ERR_CRC_MISMATCH
let packetsPaused = false;

const snrText = (v) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(1));
const rssiText = (v) => (v == null ? "—" : String(v));
const currentPreset = () => state.lora?.modemPreset ?? monitor.radio.preset;
const whoText = (num) => (num === state.myNum ? "You" : nodeName(num));
const secondsTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });

/** The class that colors an SNR by how readable it is on the current preset. */
function qualityClass(snr, base = "num") {
  const q = signalQuality(snr, currentPreset());
  return q ? `${base} q-${q.kind}` : base;
}

/** A relay known only by the last byte of its node number: a name if exactly one known node fits. */
function relayName(byte) {
  const tail = `…${byte.toString(16).padStart(2, "0")}`;
  const fits = [...state.nodes.keys()].filter((n) => (n & 0xff) === byte && n !== state.myNum);
  return fits.length === 1 ? `${nodeName(fits[0])} (likely)` : tail;
}

const linkName = (l) => (l.nums.size === 1 ? nodeName([...l.nums][0]) : relayName(l.byte));
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Who transmitted a received frame last, the node its SNR and RSSI describe. */
function lastHopText(r) {
  if (r.hopStart && r.hopStart === r.hopLimit) return whoText(r.from);
  return r.hopStart && r.relay ? relayName(r.relay) : null;
}

/** One packet as text, for the table and for Copy. */
function packetCells(r) {
  const bad = r.status === "bad";
  const { portnum: port, chIndex, undecodable } = monitor.about(r);
  let type;
  if (bad) type = "Damaged";
  else if (port != null) type = portLabel(port);
  else if (r.from === state.myNum) type = "Your packet";
  else if (!undecodable) type = "Encrypted"; // a repeat the node didn't try to read
  else if (r.ch === 0 && r.to !== BROADCAST) type = "Encrypted DM";
  else type = `Other channel (${r.ch?.toString(16).padStart(2, "0")})`;
  const tags = [];
  if (bad) tags.push(r.error === CRC_ERROR ? "CRC error" : `error ${r.error}`);
  if (r.status === "repeat") tags.push("repeat");
  if (r.status === "sent") tags.push("sent");
  if (r.status === "relayed") tags.push("relayed by you");
  if (r.dir === "rx" && !bad && r.from === state.myNum) tags.push("yours, relayed back");
  let to = "?";
  if (!bad && r.to === BROADCAST)
    to = chIndex != null ? `#${displayName(state.channels.get(chIndex) ?? { index: chIndex })}` : "Everyone";
  else if (!bad) to = whoText(r.to);
  const rx = r.dir === "rx" && !bad;
  return {
    time: secondsTime(r.ts),
    from: bad ? "?" : whoText(r.from),
    to,
    type,
    tags,
    snr: snrText(r.snr),
    rssi: rssiText(r.rssi),
    hops: rx && r.hopStart ? String(r.hopStart - r.hopLimit) : "",
    via: !rx || !r.hopStart ? "" : r.hopStart === r.hopLimit ? "direct" : r.relay ? relayName(r.relay) : "",
  };
}

const PACKET_FILTERS = {
  all: () => true,
  rx: (r) => r.dir === "rx" && r.status !== "bad",
  tx: (r) => r.dir === "tx",
  bad: (r) => r.status === "bad",
};
const packetFilter = () => PACKET_FILTERS[$("packetFilter").value] ?? PACKET_FILTERS.all;

function statTile(label, value, sub, valueClass = "stat-value") {
  return el(
    "div",
    { class: "stat" },
    el("span", { class: "stat-label", text: label }),
    el("span", { class: valueClass, text: value }),
    el("span", { class: "stat-sub", text: sub }),
  );
}

function radioSetupText(preset) {
  const r = monitor.radio;
  const p = presetParams(preset);
  const limit = snrLimit(preset);
  return [
    r.freq ? `${r.freq.toFixed(3)} MHz` : "",
    preset != null ? presetLabel(preset) + (p ? ` (SF${p.sf}, ${p.bw} kHz, coding rate 4/${p.cr})` : "") : "",
    r.slot ? `slot ${r.slot}` : "",
    r.txPower != null ? `transmit power ${r.txPower} dBm` : "",
    limit != null ? `reads signals down to about ${limit} dB SNR` : "",
    r.noise ? `noise floor ${r.noise.average} dBm, measured ${relTime(r.noise.ts)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function renderRadioStats() {
  const preset = currentPreset();
  const last = monitor.lastHeard;
  const q = last && signalQuality(last.snr, preset);
  const recent = monitor.recent(RECENT_MS);
  const t = monitor.totals;
  const util = monitor.radio.util;
  $("radioStats").replaceChildren(
    statTile(
      "Last packet",
      last ? `SNR ${snrText(last.snr)} dB` : "—",
      last
        ? [q?.label, `RSSI ${rssiText(last.rssi)} dBm`, lastHopText(last) && `from ${lastHopText(last)}`, relTime(last.ts)]
            .filter(Boolean)
            .join(" · ")
        : "Nothing heard yet",
      q ? `stat-value q-${q.kind}` : undefined,
    ),
    statTile(
      "Last 15 minutes",
      `${recent.heard} heard`,
      [`${recent.damaged} damaged`, recent.snr != null ? `median SNR ${snrText(recent.snr)} dB` : ""].filter(Boolean).join(" · "),
    ),
    statTile(
      "Channel busy",
      util ? `${util.channel.toFixed(1)}%` : "—",
      util ? `This node transmits ${util.tx.toFixed(2)}% of the time` : "Measured once a minute",
    ),
    statTile(
      "Since the node started",
      `${t.heard} heard`,
      `${t.damaged} damaged · ${plural(t.repeats, "repeat")} · ${t.sent} sent · ${t.relayed} relayed`,
    ),
  );
  $("radioSetup").textContent = radioSetupText(preset);
}

function renderLinks() {
  const links = [...monitor.links.values()].sort((a, b) => b.count - a.count || b.lastTs - a.lastTs).slice(0, 12);
  $("linkEmpty").hidden = links.length > 0;
  $("linkRows").closest(".table-wrap").hidden = !links.length;
  $("linkRows").replaceChildren(
    ...links.map((l) =>
      el(
        "tr",
        {},
        el("td", { text: linkName(l) }),
        el("td", { class: "num", text: String(l.count) }),
        el("td", { class: qualityClass(l.lastSnr), text: snrText(l.lastSnr) }),
        el("td", { class: qualityClass(l.bestSnr), text: snrText(l.bestSnr) }),
        el("td", { class: "num", text: rssiText(l.lastRssi) }),
        el("td", { text: relTime(l.lastTs) }),
      ),
    ),
  );
}

function renderPackets() {
  const keep = packetFilter();
  const shown = [];
  for (let i = monitor.rows.length - 1; i >= 0; i--) if (keep(monitor.rows[i])) shown.push(monitor.rows[i]);
  $("packetEmpty").hidden = shown.length > 0;
  $("packetEmpty").textContent = monitor.rows.length
    ? "None of these yet."
    : "Nothing yet. Packets show up here as your radio hears them.";
  $("packetRows").closest(".table-wrap").hidden = !shown.length;
  $("packetRows").replaceChildren(
    ...shown.map((r) => {
      const c = packetCells(r);
      return el(
        "tr",
        { class: r.dir === "tx" ? "tx" : r.status === "ok" ? null : r.status },
        el("td", { text: c.time }),
        el("td", { text: c.from }),
        el("td", { text: c.to }),
        el("td", { class: "type" }, c.type, ...c.tags.map((t) => el("span", { class: "tag", text: t }))),
        el("td", { class: qualityClass(r.snr), text: c.snr }),
        el("td", { class: "num", text: c.rssi }),
        el("td", { class: "num", text: c.hops }),
        el("td", { text: c.via }),
      );
    }),
  );
}

function renderRadio() {
  renderRadioStats();
  renderLinks();
  if (!packetsPaused) renderPackets();
}

let radioQueued = false;
function scheduleRadioRender() {
  if (radioQueued) return;
  radioQueued = true;
  setTimeout(() => {
    radioQueued = false;
    if ($("radioDlg").open) renderRadio();
  }, 400);
}

// --- Traceroute ---------------------------------------------------------------------------
// One trace at a time. The reply is the target's TRACEROUTE packet back to us; the SDK's own
// promise only settles on a routing ack or error, so it's used just to end early on an error.
const TRACE_GAP_MS = 31000; // the firmware takes one traceroute every 30 s from the app
const PORTNUM_TRACEROUTE = 70; // PortNum.TRACEROUTE_APP
const ROUTING_TIMEOUT = 3; // Routing_Error.TIMEOUT: the SDK giving up after a minute, not an answer
let tracing = null; // in flight: { target, sentAt, timer }
let lastTrace = null; // the latest finished: { target, sentAt, doneAt, hops, error }; one is shown
let lastTraceAt = 0;
let traceTicker = null;
let lastTracePacket = null; // { id, requestId } of the latest TRACEROUTE packet, from the raw event

/** Remembers whether a traceroute packet is a reply: the SDK's traceroute event leaves out request_id. */
function noteTracePacket(mp) {
  const d = mp.payloadVariant?.case === "decoded" ? mp.payloadVariant.value : null;
  if (d?.portnum === PORTNUM_TRACEROUTE) lastTracePacket = { id: mp.id >>> 0, requestId: d.requestId >>> 0 };
}

function onTraceRoute(p) {
  const t = tracing;
  if (!t || p.from >>> 0 !== t.target || p.to >>> 0 !== state.myNum) return;
  // A reply carries request_id; the target tracing us at the same moment doesn't.
  if (lastTracePacket?.id !== p.id >>> 0 || !lastTracePacket.requestId) return;
  finishTrace({ hops: traceHops(p.data, state.myNum, t.target) });
}

function startTrace(e) {
  e?.preventDefault(); // the field's form: Enter traces
  if (tracing || !device) return;
  const to = resolveRecipient($("traceTo").value, knownNodes(), state.myNum);
  if (to.error) return traceError(to.error);
  const target = to.num;
  const wait = lastTraceAt + TRACE_GAP_MS - Date.now();
  if (wait > 0) return toast(`Your node sends one traceroute every 30 seconds. Try again in ${Math.ceil(wait / 1000)} s.`);
  $("traceError").hidden = true;
  lastTrace = null;
  lastTraceAt = Date.now();
  const t = { target, sentAt: Date.now() };
  t.timer = setTimeout(() => tracing === t && finishTrace({ error: "timeout" }), TRACE_WAIT_MS);
  tracing = t;
  device.traceRoute(target).catch((e) => {
    // A routing error for the request (nobody passed it on, say) ends the wait early.
    if (tracing === t && e?.error != null && e.error !== ROUTING_TIMEOUT) finishTrace({ error: e });
  });
  clearInterval(traceTicker);
  traceTicker = setInterval(() => {
    if (!tracing && Date.now() >= lastTraceAt + TRACE_GAP_MS) clearInterval(traceTicker);
    if ($("radioDlg").open) renderTraceControls();
  }, 1000);
  renderTrace();
}

function finishTrace({ hops = null, error = null }) {
  const t = tracing;
  if (!t) return;
  clearTimeout(t.timer);
  tracing = null;
  lastTrace = { target: t.target, sentAt: t.sentAt, doneAt: Date.now(), hops, error };
  if ($("radioDlg").open) renderTrace();
}

/** Stops waiting. A late answer is ignored; the node still won't send another for 30 s. */
function cancelTrace() {
  const t = tracing;
  if (!t) return;
  clearTimeout(t.timer);
  tracing = null;
  renderTrace();
  $("traceTo").focus();
}

function traceError(text) {
  $("traceError").textContent = text;
  $("traceError").hidden = false;
  $("traceTo").focus();
}

function renderTraceControls() {
  const btn = $("traceBtn");
  const wait = Math.ceil((lastTraceAt + TRACE_GAP_MS - Date.now()) / 1000);
  btn.disabled = Boolean(tracing) || wait > 0;
  btn.textContent = tracing ? "Tracing…" : wait > 0 ? `Wait ${wait} s` : "Start";
  const left = $("traceLeft");
  if (tracing && left) left.textContent = `${Math.max(0, Math.ceil((tracing.sentAt + TRACE_WAIT_MS - Date.now()) / 1000))} s`;
}

/** The one trace shown: waiting for an answer, or the latest result. */
function renderTrace() {
  $("traceResults").replaceChildren(...(tracing ? [waitingCard(tracing)] : lastTrace ? [traceCard(lastTrace)] : []));
  renderTraceControls();
}

function traceHead(t, extra = "") {
  return el("p", { class: "trace-head" }, el("strong", { text: nodeName(t.target) }), ` · ${secondsTime(t.sentAt)}${extra}`);
}

function waitingCard(t) {
  return el(
    "div",
    { class: "trace waiting" },
    el(
      "div",
      { class: "trace-wait" },
      el(
        "div",
        {},
        traceHead(t),
        el("p", { class: "trace-why" }, "Waiting for an answer… ", el("span", { id: "traceLeft", "aria-hidden": "true" })),
      ),
      el("button", { class: "btn", type: "button", text: "Cancel", onclick: cancelTrace }),
    ),
  );
}

const hopName = (num) => (num === UNKNOWN_HOP ? "Unknown relay" : whoText(num));

function traceCard(t) {
  const head = traceHead(t, t.hops ? ` · answered in ${((t.doneAt - t.sentAt) / 1000).toFixed(1)} s` : "");
  if (!t.hops) {
    const why =
      t.error === "timeout"
        ? "No answer within 30 seconds. The node may be out of range or switched off, or a relay on the way didn't pass the request on."
        : `No answer: ${routingReason(t.error)}.`;
    return el("div", { class: "trace failed" }, head, el("p", { class: "trace-why", text: why }));
  }
  return el(
    "div",
    { class: "trace" },
    head,
    el("div", { class: "trace-paths" }, tracePath("There", t.hops.towards), tracePath("Back", t.hops.back)),
  );
}

function tracePath(title, hops) {
  if (!hops) return el("div", { class: "trace-path" }, el("h4", { text: title }), el("p", { class: "muted", text: "Not reported by this node's firmware." }));
  const relays = hops.length - 2;
  return el(
    "div",
    { class: "trace-path" },
    el("h4", { text: `${title} · ${relays ? plural(relays, "relay") : "direct"}` }),
    el(
      "ol",
      { class: "hops" },
      ...hops.map((h, i) =>
        el("li", {}, i ? hopSignal(h.snr) : null, el("span", { class: "hop-name", text: hopName(h.num) })),
      ),
    ),
  );
}

/** The link into a hop: how well that radio heard the one before it. */
function hopSignal(snr) {
  if (snr == null) return el("span", { class: "hop-link muted", text: "signal not reported" });
  const q = signalQuality(snr, currentPreset());
  return el(
    "span",
    { class: "hop-link" },
    el("span", { class: qualityClass(snr, "hop-snr"), text: `${snrText(snr)} dB` }),
    q ? ` ${q.label.toLowerCase()}` : "",
  );
}

function openRadio() {
  fillNodeSuggestions($("traceToList"));
  renderTrace();
  renderRadio();
  $("radioDlg").showModal();
}

function togglePausePackets() {
  packetsPaused = !packetsPaused;
  $("pausePacketsBtn").textContent = packetsPaused ? "Resume" : "Pause";
  $("pausePacketsBtn").setAttribute("aria-pressed", String(packetsPaused));
  if (!packetsPaused) renderPackets();
}

async function copyPackets() {
  const rows = monitor.rows.filter(packetFilter());
  if (!rows.length) return toast("No packets to copy.");
  const lines = [["Time", "From", "To", "Type", "SNR", "RSSI", "Hops", "Via"].join("\t")];
  for (const r of rows) {
    const c = packetCells(r);
    lines.push([c.time, c.from, c.to, [c.type, ...c.tags].join(", "), c.snr, c.rssi, c.hops, c.via].join("\t"));
  }
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    toast(`Copied ${rows.length} packet${rows.length === 1 ? "" : "s"}, oldest first.`);
  } catch {
    toast("Couldn't copy.");
  }
}

// --- Settings dialog ---------------------------------------------------------------------------
const regionKey = (code) => (code ? Object.keys(REGION_CODES).find((k) => REGION_CODES[k] === code) : undefined);

function fillRegions(sel, selected) {
  const keys = Object.keys(REGION_CODES).filter((k) => k !== "UNSET");
  keys.sort((a, b) => (REGION_LABELS[a] ? 0 : 1) - (REGION_LABELS[b] ? 0 : 1)); // stable: labeled ones first
  sel.replaceChildren(...keys.map((k) => el("option", { value: k, text: REGION_LABELS[k] ?? k })));
  sel.value = selected;
}

function fillPresets(sel, selected) {
  sel.replaceChildren(...PRESET_CHOICES.map((p) => el("option", { value: String(p.value), text: p.label })));
  sel.value = String(selected);
}

function savePresetFromSettings() {
  const preset = Number($("setPreset").value);
  if (!state.lora) return toast("The radio settings haven't loaded yet.");
  if (state.lora.usePreset && state.lora.modemPreset === preset) return toast("That preset is already set.");
  settings.pendingPreset = preset; // checked after the restart (onConfigured)
  announceAfterRestart();
  $("settingsDlg").close();
  showBoot(`Switching to ${presetLabel(preset)}…`, "Your node restarts for a few seconds to apply it.");
  setPill("Restarting…", "busy");
  // Keep every other LoRa setting; only the preset changes. The firmware applies it
  // when the edit transaction is committed, saves, and restarts; the runtime then
  // flushes storage and reloads. The SDK queues these three in order as they're
  // called, so there's no need to wait on each acknowledgement.
  const lora = { ...state.lora, usePreset: true, modemPreset: preset };
  device.beginEditSettings().catch(() => {});
  device.setConfig({ payloadVariant: { case: "lora", value: lora } }).catch(() => {});
  device.commitEditSettings().catch(() => {});
  expectRestart();
}

/** After asking the firmware to save and restart: if it doesn't, go back to the app. */
function expectRestart() {
  setTimeout(() => {
    if (state.phase !== "boot") return;
    showApp();
    toast("The node didn't restart. Settings → Diagnostics has its log.");
  }, 30000);
}

function fillRoles(sel, selected) {
  const choices = ROLE_CHOICES.map((r) => [r.value, r.label]);
  // A role set elsewhere that this app doesn't offer still shows, so the list isn't wrong.
  if (!ROLE_CHOICES.some((r) => r.value === selected)) choices.unshift([selected, `${roleLabel(selected)} (set elsewhere)`]);
  sel.replaceChildren(...choices.map(([v, t]) => el("option", { value: String(v), text: t })));
  sel.value = String(selected);
  renderRoleHelp();
}

function renderRoleHelp() {
  const help = ROLE_CHOICES.find((r) => r.value === Number($("setRole").value))?.help ?? "Set by another app.";
  $("roleHelp").textContent = `${help} The node restarts for a few seconds to apply it.`;
}

function saveRoleFromSettings() {
  const role = Number($("setRole").value);
  if (!state.device) return toast("The node's settings haven't loaded yet.");
  if (state.device.role === role) return toast("That role is already set.");
  const change = roleChange(state.device, myUser(), role);
  settings.pendingRole = role; // checked after the restart (onConfigured)
  if (role !== ROLE.CLIENT_HIDDEN) announceAfterRestart();
  $("settingsDlg").close();
  showBoot(`Switching to ${roleLabel(role)}…`, "Your node restarts for a few seconds to apply it.");
  setPill("Restarting…", "busy");
  // In one edit transaction the firmware saves both and restarts once, on commit.
  device.beginEditSettings().catch(() => {});
  if (change.owner) device.setOwner(change.owner).catch(() => {});
  device.setConfig({ payloadVariant: { case: "device", value: change.device } }).catch(() => {});
  device.commitEditSettings().catch(() => {});
  expectRestart();
}

function fillAnnounce() {
  const sel = $("setAnnounce");
  const secs = state.device?.nodeInfoBroadcastSecs || 0;
  const choices = ANNOUNCE_CHOICES.map((c) => [
    c.value,
    c.value === DEFAULT_ANNOUNCE_SECS ? `${c.label} (recommended)` : c.label,
  ]);
  // An interval set by another app still shows, so the list isn't wrong. 0 is the firmware's 3 hours.
  const current = secs || ANNOUNCE_CHOICES[1].value;
  if (!choices.some(([v]) => v === current)) choices.unshift([current, `${announceLabel(current)} (set elsewhere)`]);
  sel.replaceChildren(...choices.map(([v, t]) => el("option", { value: String(v), text: t })));
  sel.value = String(current);
  const hidden = state.device?.role === ROLE.CLIENT_HIDDEN;
  sel.disabled = hidden || !state.device;
  $("announceHelp").textContent = hidden
    ? "Client Hidden never announces itself."
    : "How often your node broadcasts its name and key, so others can see you and message you. " +
      "It also introduces itself to each node it hears for the first time.";
}

/** Sets how often the node announces itself. It takes effect without a restart. */
function applyAnnounce(secs, { quiet = false } = {}) {
  if (!device || !state.device) return;
  state.device = { ...state.device, nodeInfoBroadcastSecs: secs };
  // The SDK opens an edit transaction on the first setConfig and leaves it open until a commit,
  // and the firmware saves only on commit, which always restarts the node. This setting needs no
  // restart, so it goes outside a transaction (the SDK skips opening one while it thinks one is
  // open), and the firmware saves it straight away. A transaction left open would also hold back
  // the next name change's save and restart.
  const wasPending = device.pendingSettingsChanges;
  device.pendingSettingsChanges = true;
  device.setConfig({ payloadVariant: { case: "device", value: state.device } }).catch(() => {});
  device.pendingSettingsChanges = wasPending; // setConfig reads it before its first await
  if (!quiet) toast(`Your node will announce itself ${announceLabel(secs).toLowerCase()}.`);
}

function fillAdapters(sel) {
  const opts = [["", ADAPTER_LABELS[""]]];
  for (const [id, a] of Object.entries(ADAPTERS))
    if (!HIDDEN_ADAPTERS.has(id)) opts.push([id, ADAPTER_LABELS[id] ?? a.label ?? id]);
  opts.sort((a, b) => (b[0] === DEFAULT_ADAPTER) - (a[0] === DEFAULT_ADAPTER));
  sel.replaceChildren(
    ...opts.map(([v, t]) => el("option", { value: v, text: v === DEFAULT_ADAPTER ? `${t} (recommended)` : t })),
  );
  sel.value = HIDDEN_ADAPTERS.has(settings.adapterId) ? DEFAULT_ADAPTER : settings.adapterId ?? DEFAULT_ADAPTER;
}

function renderRadioInfo() {
  const l = state.lora;
  const known = [...state.nodes.keys()].filter((n) => n !== state.myNum).length;
  $("radioInfo").textContent = [
    l ? `Preset ${PRESET_NAMES[l.modemPreset] ?? l.modemPreset}` : "",
    l ? (l.txEnabled ? "transmit on" : "transmit off") : "",
    `${known} node${known === 1 ? "" : "s"} known`,
    state.lastRx ? `last packet ${relTime(state.lastRx)}` : "nothing heard yet this session",
  ]
    .filter(Boolean)
    .join(" · ");
}

function openSettings() {
  const me = myUser();
  $("setId").textContent = nodeId(state.myNum ?? 0);
  $("setLong").value = me?.longName ?? "";
  $("setShort").value = me?.shortName ?? "";
  fillRegions($("setRegion"), regionKey(state.lora?.region) ?? DEFAULT_REGION);
  fillPresets($("setPreset"), state.lora?.modemPreset ?? 0);
  fillRoles($("setRole"), state.device?.role ?? ROLE.CLIENT);
  fillAnnounce();
  fillAdapters($("setAdapter"));
  renderRadioInfo();
  renderStorageInfo();
  privateKeyShown = false;
  renderKeys();
  $("settingsDlg").showModal();
  if ($("diagDetails").open) renderLog();
}

function saveNameFromSettings() {
  const owner = readOwner($("setLong"), $("setShort"));
  if (!owner) return toast("Enter a name, and a short name of up to 4 characters.");
  const me = myUser();
  if (me?.longName === owner.longName && me?.shortName === owner.shortName) return toast("That's already your name.");
  $("settingsDlg").close();
  saveOwner(owner);
}

async function saveRegionFromSettings() {
  const key = $("setRegion").value;
  const code = REGION_CODES[key];
  if (state.lora?.region === code) return toast("That region is already set.");
  const wasUnset = !state.lora || state.lora.region === 0;
  const problem = await applyRegion(code);
  if (problem) return toast(problem);
  if (wasUnset) {
    announceAfterRestart();
    await runtime.stop();
    return location.reload(); // first region: new key and node number, so restart
  }
  announceSelf(); // the radio retuned in place: tell whoever is on the new frequency
  state.lora = { ...state.lora, region: code };
  renderRadioInfo();
  render();
  toast(`Region set to ${REGION_LABELS[key] ?? key}.`);
}

// --- Keys (Settings > Advanced) -----------------------------------------------------------------
let privateKeyShown = false;
const MASK = "•".repeat(44); // as long as a base64 32-byte key

function keyText(bytes) {
  return bytes?.length === 32 ? bytesToBase64(bytes) : null;
}

function renderKeys() {
  const pub = keyText(state.security?.publicKey) ?? keyText(myUser()?.publicKey);
  const priv = keyText(state.security?.privateKey);
  const none = "Not made yet: your node gets its keys when you choose a region.";
  const pubEl = $("pubKey");
  pubEl.textContent = pub ?? none;
  pubEl.classList.toggle("missing", !pub);
  $("copyPubKeyBtn").disabled = !pub;

  // The private key is only put in the page while it's shown.
  const privEl = $("privKey");
  const show = privateKeyShown && !!priv;
  privEl.textContent = !priv ? none : show ? priv : MASK;
  privEl.classList.toggle("missing", !priv);
  privEl.classList.toggle("masked", !!priv && !show);
  const btn = $("togglePrivKeyBtn");
  btn.disabled = !priv;
  btn.setAttribute("aria-pressed", String(show));
  btn.setAttribute("aria-label", show ? "Hide private key" : "Show private key");
  btn.title = show ? "Hide" : "Show";
}

// --- Storage, backup and restore ---------------------------------------------------------------
// The node (firmware files in IndexedDB) and its chats (localStorage) live in this browser.
// Chrome keeps site data "best effort" unless the site is granted persistent storage, and
// it decides that itself without asking (bookmarked or installed sites, ones used a lot).
let storagePersisted = null; // null: unknown or not supported

async function requestPersistentStorage() {
  if (!navigator.storage?.persist) return;
  try {
    storagePersisted = (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    storagePersisted = false;
  }
  renderStorageInfo();
}

function renderStorageInfo() {
  $("storageInfo").textContent =
    storagePersisted === true
      ? "This browser keeps your node's data until you clear it."
      : storagePersisted === false
        ? "This browser may clear your node's data if the disk gets full, so keep a backup. Bookmarking this page or installing it as an app makes that less likely."
        : "";
}

async function downloadBackup() {
  if (!runtime || state.myNum == null) return toast("Connect your stick first.");
  let files;
  try {
    files = await runtime.readFiles();
  } catch (e) {
    return toast(`Couldn't read your node: ${e?.message || e}`);
  }
  store?.saveNow();
  let chat = {};
  try {
    chat = JSON.parse(localStorage.getItem(chatStorageKey(state.myNum)) || "{}");
  } catch {
    /* unreadable history: back up the node without it */
  }
  const me = myUser();
  const backup = makeBackup({ files, node: { num: state.myNum, longName: me?.longName, shortName: me?.shortName }, chat });
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: "application/json" }));
  const a = el("a", { href: url, download: backupFileName(state.myNum) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast("Backup downloaded. Keep it somewhere private.");
}

let chosenBackup = null; // { backup, text } waiting for the user to confirm

async function onRestoreFileChosen(e) {
  const file = e.target.files?.[0];
  e.target.value = ""; // choosing the same file again should fire change again
  if (!file) return;
  let backup, text;
  try {
    text = await file.text();
    backup = parseBackup(text);
  } catch (err) {
    return toast(err?.message || "Couldn't read that file.");
  }
  chosenBackup = { backup, text };
  const { node, created } = backup;
  const name = node.longName || nodeId(node.num);
  const when = created ? `, backed up ${new Date(created).toLocaleString()}` : "";
  const same = node.num === state.myNum ? " That's the node this browser has now." : "";
  $("restoreSummary").textContent = `${name} (${nodeId(node.num)})${when}.${same}`;
  $("restoreDlg").showModal();
}

async function confirmRestore() {
  if (!chosenBackup) return;
  const { backup, text } = chosenBackup;
  chosenBackup = null;
  try {
    sessionStorage.setItem(RESTORE_KEY, text); // applied by connect() after the reload
  } catch {
    $("restoreDlg").close();
    return toast("That backup is too big to restore in this browser.");
  }
  // Chats and app settings go straight in; the firmware files wait for the next start.
  store?.saveNow();
  store = null; // so nothing, like the unload handler, saves the old chats over the restored ones
  localStorage.setItem(chatStorageKey(backup.node.num), JSON.stringify(backup.chat));
  for (const k of ["pendingOwner", "pendingPreset", "pendingRole", "announce"]) delete settings[k];
  settings.setupDone = true;
  saveSettings();
  sessionStorage.removeItem(MANUAL_KEY); // reconnect on its own after the reload
  $("restoreDlg").close();
  if ($("settingsDlg").open) $("settingsDlg").close();
  showBoot("Restoring your node…", "Your node restarts with the backup.");
  setPill("Restarting…", "busy");
  try {
    await runtime?.stop();
  } catch {
    /* restarting anyway */
  }
  location.reload();
}

// --- Factory reset ---------------------------------------------------------------------------------
function openReset() {
  const num = state.myNum;
  $("resetSummary").textContent =
    `This erases everything this browser keeps for ${nodeName(num)} (${nodeId(num)}): its keys, name, radio ` +
    "settings, channels, the nodes it has heard, and all messages.";
  $("resetConfirmBtn").disabled = false;
  $("resetDlg").showModal();
}

async function factoryReset() {
  if (!runtime) return;
  $("resetConfirmBtn").disabled = true;
  $("resetDlg").close();
  if ($("settingsDlg").open) $("settingsDlg").close();
  showBoot("Erasing this node…", "Deleting its keys, settings and chats from this browser.");
  setPill("Resetting…", "busy");
  store = null; // so nothing, like the unload handler, saves the chats again
  try {
    await runtime.erase(); // the firmware's files first: if that fails, nothing else has changed
  } catch (e) {
    return fail(e);
  }
  for (const area of [localStorage, sessionStorage])
    for (const k of keysErasedOnReset(Object.keys(area), SETTINGS_KEY)) area.removeItem(k);
  const kept = settingsAfterReset(settings);
  for (const k of Object.keys(settings)) delete settings[k];
  Object.assign(settings, kept);
  saveSettings();
  location.reload(); // reconnects on its own and boots a new node into setup
}

// --- USB plug events ------------------------------------------------------------------------------
function onUsbDisconnect(e) {
  if (!usbDevice || e.device !== usbDevice) return;
  state.unplugged = true;
  runtime?.halt();
  runtime?.flush(); // the files are still in memory: save them
  store?.saveNow();
  setPill("Unplugged", "err");
  showBanner("Your LoRa stick was unplugged. Plug it back in to reconnect.", "err");
}

function onUsbConnect(e) {
  if (state.unplugged && e.device.vendorId === 0x1a86) location.reload(); // reconnects on load
}

// --- Wiring ---------------------------------------------------------------------------------------------
$("connectBtn").addEventListener("click", async () => {
  sessionStorage.removeItem(MANUAL_KEY);
  if (nodeStarted) return location.reload(); // a fresh page gives a clean firmware instance
  let dev;
  try {
    // Reuse a stick this site may already use; only show Chrome's picker if there isn't one.
    dev = (await findGrantedStick()) ?? (await requestStick());
  } catch (e) {
    if (e?.name === "NotFoundError") return; // picker closed without choosing
    return fail(e);
  }
  connect(dev);
});
$("setupForm").addEventListener("submit", submitSetup);
$("setupShort").addEventListener("input", () => (shortTouched = true));
$("setupLong").addEventListener("input", () => {
  if (!shortTouched) $("setupShort").value = suggestShortName($("setupLong").value);
});
for (const [id, max] of [
  ["setupLong", MAX_LONG_NAME_BYTES],
  ["setupShort", MAX_SHORT_NAME_BYTES],
  ["setLong", MAX_LONG_NAME_BYTES],
  ["setShort", MAX_SHORT_NAME_BYTES],
]) {
  $(id).addEventListener("input", (e) => {
    const v = clampBytes(e.target.value, max);
    if (v !== e.target.value) e.target.value = v;
  });
}
// Settings and Radio keep their title bar in place while the body scrolls: show the hairline
// under it once something is beneath. (A dialog reopens where it was left, so the class stays.)
// Scroll events don't bubble, so listen as they pass.
document.addEventListener(
  "scroll",
  (e) => {
    const body = e.target;
    if (body instanceof Element && body.matches(".dialog-head + .dialog-body"))
      body.parentElement.classList.toggle("scrolled", body.scrollTop > 0);
  },
  true,
);

$("composer").addEventListener("submit", sendMessage);
$("msgInput").addEventListener("input", updateByteCount);
$("msgInput").addEventListener("keydown", (e) => {
  if (e.key === "Escape" && replyingTo) {
    e.preventDefault();
    clearReply();
  }
});
$("replyCancelBtn").addEventListener("click", () => {
  clearReply();
  $("msgInput").focus();
});
$("backBtn").addEventListener("click", () => {
  $("appView").dataset.pane = "list";
  render();
});
$("settingsBtn").addEventListener("click", openSettings);
$("radioBtn").addEventListener("click", openRadio);
$("packetFilter").addEventListener("change", renderPackets);
$("pausePacketsBtn").addEventListener("click", togglePausePackets);
$("clearPacketsBtn").addEventListener("click", () => {
  monitor.clear();
  renderRadio();
});
$("copyPacketsBtn").addEventListener("click", copyPackets);
$("traceForm").addEventListener("submit", startTrace);
$("traceTo").addEventListener("input", () => ($("traceError").hidden = true));
$("saveNameBtn").addEventListener("click", saveNameFromSettings);
$("saveRegionBtn").addEventListener("click", saveRegionFromSettings);
$("savePresetBtn").addEventListener("click", savePresetFromSettings);
$("setRole").addEventListener("change", renderRoleHelp);
$("saveRoleBtn").addEventListener("click", saveRoleFromSettings);
$("setAnnounce").addEventListener("change", (e) => applyAnnounce(Number(e.target.value)));
$("setAdapter").addEventListener("change", (e) => {
  settings.adapterId = e.target.value;
  saveSettings();
  toast("Saved. It's used the next time you connect.");
});
$("reconnectBtn").addEventListener("click", async () => {
  await runtime?.stop();
  location.reload();
});
$("diagDetails").addEventListener("toggle", () => $("diagDetails").open && renderLog());
$("copyLogBtn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(logLines.join("\n"));
    toast("Log copied.");
  } catch {
    toast("Couldn't copy. Select the text and copy it instead.");
  }
});
$("togglePrivKeyBtn").addEventListener("click", () => {
  privateKeyShown = !privateKeyShown;
  renderKeys();
});
$("copyPubKeyBtn").addEventListener("click", async () => {
  const pub = keyText(state.security?.publicKey) ?? keyText(myUser()?.publicKey);
  if (!pub) return;
  try {
    await navigator.clipboard.writeText(pub);
    toast("Public key copied.");
  } catch {
    toast("Couldn't copy. Select the key and copy it instead.");
  }
});
// Hide the private key again whenever Settings closes.
$("settingsDlg").addEventListener("close", () => {
  privateKeyShown = false;
  renderKeys();
});
$("addChannelBtn").addEventListener("click", openAddChannel);
$("newDmBtn").addEventListener("click", openNewDm);
$("dmForm").addEventListener("submit", submitNewDm);
$("dmCancelBtn").addEventListener("click", () => $("dmDlg").close());
for (const id of ["dmTo", "dmText"]) $(id).addEventListener("input", () => ($("dmError").hidden = true));
// Enter in "To" moves on to the message instead of sending a message that isn't written yet.
$("dmTo").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing) return;
  e.preventDefault();
  $("dmText").focus();
});
$("channelForm").addEventListener("submit", submitAddChannel);
$("chCancelBtn").addEventListener("click", () => $("channelDlg").close());
$("chKey").addEventListener("input", checkKeyAsTyped);
for (const r of document.querySelectorAll('input[name="chKeyKind"]')) r.addEventListener("change", onKeyKindChanged);
$("infoBtn").addEventListener("click", () => (state.active.startsWith("dm:") ? openDmInfo() : openChannelInfo()));
$("dmInfoCloseBtn").addEventListener("click", () => $("dmInfoDlg").close());
$("dmInfoDlg").addEventListener("close", () => {
  delete $("deleteDmBtn").dataset.confirm;
  $("dmDeleteNote").hidden = true;
});
$("deleteDmBtn").addEventListener("click", deleteDm);
const reactChoice = (e, label = `React ${e}`) =>
  el("button", { type: "button", class: "react-choice", text: e, "aria-label": label, title: label, onclick: () => pickReaction(e) });
$("reactPicker").replaceChildren(
  el("div", { class: "react-row" }, ...QUICK_REACTIONS.map((e) => reactChoice(e))),
  el(
    "div",
    { class: "react-row" },
    ...HOP_REACTIONS.map((e, hops) =>
      reactChoice(e, `React ${e}: ${hops ? `heard ${hops} ${hops === 1 ? "hop" : "hops"} away` : "heard directly"}`),
    ),
  ),
);
// beforetoggle, not toggle: it fires as the picker closes, before the click that closed it, so
// openReactPicker can tell that click apart; toggle comes after.
$("reactPicker").addEventListener("beforetoggle", (e) => {
  if (e.newState !== "closed") return;
  pickClosed = { ...(pickFor ?? {}), at: Date.now() };
  pickFor = null;
});
$("chInfoCloseBtn").addEventListener("click", () => $("channelInfoDlg").close());
$("channelInfoDlg").addEventListener("close", () => {
  delete $("removeChannelBtn").dataset.confirm;
  $("chRemoveNote").hidden = true;
});
$("removeChannelBtn").addEventListener("click", removeChannel);
$("copyChannelKeyBtn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("chInfoKey").textContent);
    toast("Channel key copied.");
  } catch {
    toast("Couldn't copy. Select the key and copy it instead.");
  }
});
$("backupBtn").addEventListener("click", downloadBackup);
$("restoreBtn").addEventListener("click", () => $("restoreFile").click());
$("setupRestoreBtn").addEventListener("click", () => $("restoreFile").click());
$("restoreFile").addEventListener("change", onRestoreFileChosen);
$("restoreCancelBtn").addEventListener("click", () => {
  chosenBackup = null;
  $("restoreDlg").close();
});
$("restoreConfirmBtn").addEventListener("click", confirmRestore);
$("resetBtn").addEventListener("click", openReset);
$("resetBackupBtn").addEventListener("click", downloadBackup);
$("resetCancelBtn").addEventListener("click", () => $("resetDlg").close());
$("resetConfirmBtn").addEventListener("click", factoryReset);
$("disconnectBtn").addEventListener("click", async () => {
  sessionStorage.setItem(MANUAL_KEY, "1");
  store?.saveNow();
  await runtime?.stop();
  location.reload();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden || state.phase !== "app") return;
  if (isViewing(state.active)) store.markRead(state.active);
  updateTitle();
  render();
});
window.addEventListener("beforeunload", () => {
  store?.saveNow();
  runtime?.flush();
});
// Keep "5 min ago" labels fresh.
setInterval(() => {
  render();
  if ($("settingsDlg").open) renderRadioInfo();
  if ($("radioDlg").open) renderRadio();
}, 30000);

async function init() {
  document.title = APP_NAME;
  $("appName").textContent = BRAND;
  registerServiceWorker(); // works offline, as a website or as the installed app
  $("installLink").hidden = isInstalledApp();
  // The step 2 picture copies Chrome's device window, which names the site asking.
  if (location.host && location.host.length <= 12) $("pickerHost").textContent = location.host;
  showView("connect");
  if (!webUsbSupported()) {
    $("browserWarn").hidden = false;
    $("connectBtn").disabled = true;
    return;
  }
  navigator.usb.addEventListener("disconnect", onUsbDisconnect);
  navigator.usb.addEventListener("connect", onUsbConnect);
  if (sessionStorage.getItem(MANUAL_KEY) === "1") return;
  let dev = null;
  try {
    dev = await findGrantedStick();
  } catch {
    /* no access to the device list; fall back to the Connect button */
  }
  if (dev) connect(dev);
}

init();
