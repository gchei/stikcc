// Pure helpers for the neighborhood app (app.js). No DOM, no wasm, so they run
// under `node --test` (see test/app-util.test.mjs).

export const BROADCAST = 0xffffffff;
export const MAX_LONG_NAME_BYTES = 24; // firmware MAX_LONG_NAME_BYTES (meshUtils.h)
export const MAX_SHORT_NAME_BYTES = 4; // meshtastic_User.short_name[5]
export const MAX_TEXT_BYTES = 200; // stays well under the 233-byte LoRa payload

const encoder = new TextEncoder();
export const byteLength = (s) => encoder.encode(s).length;

/** Trim `s` to at most `max` UTF-8 bytes without splitting a character. */
export function clampBytes(s, max) {
  let out = "";
  let n = 0;
  for (const ch of s) {
    const b = byteLength(ch);
    if (n + b > max) break;
    out += ch;
    n += b;
  }
  return out;
}

/** Node number -> the "!1a2b3c4d" form Meshtastic apps show. */
export const nodeId = (num) => "!" + (num >>> 0).toString(16).padStart(8, "0");

/**
 * The node a "To" field means. Accepts a node ID ("!1a2b3c4d" or "1a2b3c4d"), a suggestion as
 * listed ("Name (!1a2b3c4d)"), or a long or short name, ignoring case. A name wins over a bare
 * ID that spells the same, so a node called "deadbeef" can still be found by name.
 * @param {string} text
 * @param {Array<{num: number, longName?: string, shortName?: string}>} nodes  the nodes heard
 * @param {number} myNum
 * @returns {{num: number} | {error: string}}
 */
export function resolveRecipient(text, nodes, myNum) {
  const t = text.trim();
  if (!t) return { error: "Enter a name or node ID." };
  const lower = t.toLowerCase();
  const named = nodes.filter((n) => n.longName?.toLowerCase() === lower || n.shortName?.toLowerCase() === lower);
  let num;
  const id = t.match(/\(!([0-9a-f]{8})\)$/i) ?? (named.length ? null : t.match(/^!?([0-9a-f]{8})$/i));
  if (id) num = parseInt(id[1], 16);
  else if (named.length === 1) num = named[0].num >>> 0;
  else if (named.length > 1) return { error: `More than one node is called “${t}”. Pick one from the list, or enter its node ID.` };
  else return { error: `No node called “${t}” has been heard. Check the name, or enter its node ID (like !1a2b3c4d).` };
  if (num === 0 || num === BROADCAST) return { error: "That isn't a node ID." };
  if (num === myNum >>> 0) return { error: "That's this node." };
  return { num };
}

/** How a node appears in the "To" suggestions; resolveRecipient reads it back. */
export const recipientLabel = (num, longName) => (longName ? `${longName} (${nodeId(num)})` : nodeId(num));

/** True for an empty name or the firmware's default, e.g. "Meshtastic 2950". */
export const isDefaultName = (name) => !name || /^Meshtastic [0-9a-f]{4}$/i.test(name);

/** A short name (up to 4 bytes) from a long name: initials, or the first letters. */
export function suggestShortName(longName) {
  const words = longName.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const s = words.length > 1 ? words.map((w) => [...w][0]).join("") : [...words[0]].slice(0, 4).join("");
  return clampBytes(s.toUpperCase(), MAX_SHORT_NAME_BYTES);
}

/**
 * Which conversation a text packet belongs to: "ch:<index>" for a channel
 * broadcast, "dm:<other node>" for a direct message in either direction.
 */
export function convKeyFor({ from, to, channel }, myNum) {
  if (to >>> 0 === BROADCAST) return `ch:${channel ?? 0}`;
  return `dm:${from >>> 0 === myNum >>> 0 ? to >>> 0 : from >>> 0}`;
}

export function parseConvKey(key) {
  const [kind, n] = key.split(":");
  return { kind, num: Number(n) };
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago". */
export function relTime(ts, now = Date.now()) {
  if (!ts) return "never";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

export const hopsLabel = (h) => (h == null ? "" : h === 0 ? "direct" : `${h} hop${h === 1 ? "" : "s"} away`);

// Routing_Error (mesh.proto) -> plain words, for a message that wasn't delivered.
const ROUTING_REASONS = {
  1: "no route to that node",
  2: "the node refused it",
  3: "timed out",
  4: "no radio available",
  5: "no one acknowledged it",
  6: "channel mismatch",
  7: "message too long",
  8: "no response",
  9: "radio duty-cycle limit reached, try again later",
  32: "bad request",
  33: "not authorized",
  34: "encryption failed",
  35: "they don't have your key yet. Try again in a minute",
  38: "sending too fast. Wait a couple of seconds and try again",
  39: "this node doesn't have their key yet, so it can't encrypt it",
};
export function routingReason(err) {
  if (err && typeof err === "object" && "error" in err) return ROUTING_REASONS[err.error] ?? `error ${err.error}`;
  return err?.message || "unknown error";
}

// Config.LoRaConfig.ModemPreset -> the channel name apps show for the primary channel.
export const PRESET_NAMES = [
  "LongFast",
  "LongSlow",
  "VeryLongSlow",
  "MediumSlow",
  "MediumFast",
  "ShortSlow",
  "ShortFast",
  "LongModerate",
  "ShortTurbo",
];

// Presets offered in Settings, longest range first. VERY_LONG_SLOW (2) is deprecated.
export const PRESET_CHOICES = [
  { value: 1, label: "Long Slow" },
  { value: 7, label: "Long Moderate" },
  { value: 0, label: "Long Fast (Meshtastic default)" },
  { value: 3, label: "Medium Slow" },
  { value: 4, label: "Medium Fast" },
  { value: 5, label: "Short Slow" },
  { value: 6, label: "Short Fast" },
  { value: 8, label: "Short Turbo" },
];
/** The preset a new node starts on, after first launch or a factory reset: Medium Fast (the firmware's is Long Fast). */
export const DEFAULT_MODEM_PRESET = 4;

// --- Device role --------------------------------------------------------------------------------
/** The firmware's role numbers for the roles offered here. */
export const ROLE = { CLIENT: 0, CLIENT_MUTE: 1, ROUTER: 2, CLIENT_HIDDEN: 8, ROUTER_LATE: 11 };

/**
 * The roles a browser node can use. Tracker, Sensor, TAK, TAK Tracker and Lost and Found need
 * GPS, sensors or ATAK, which it doesn't have. Client Base needs favorites, which this app doesn't
 * have yet. Repeater and Router Client are deprecated, and the firmware turns them into Client.
 */
export const ROLE_CHOICES = [
  { value: ROLE.CLIENT, label: "Client", help: "Sends, receives and relays messages for others. Right for most people." },
  {
    value: ROLE.CLIENT_MUTE,
    label: "Client Mute",
    help: "Sends and receives, but doesn't relay for others. Use it when another radio of yours nearby already relays, like a second one in the same house.",
  },
  {
    value: ROLE.CLIENT_HIDDEN,
    label: "Client Hidden",
    help: "Stays quiet: doesn't announce itself, and relays only messages on its own channels. People who haven't heard from you can't send you a direct message until you message them first.",
  },
  {
    value: ROLE.ROUTER_LATE,
    label: "Router Late",
    help: "Relays everything it hears, after other nodes have had their turn, to fill gaps in coverage. For a well-placed node that stays on. Other apps show it as not taking messages.",
  },
  {
    value: ROLE.ROUTER,
    label: "Router",
    help: "Relays everything it hears, ahead of other nodes. Only for a node in an exceptional spot, like a rooftop or hilltop, that stays on around the clock; anywhere else it makes the mesh worse. Other apps show it as not taking messages.",
  },
];

const ROLE_NAMES = {
  0: "Client",
  1: "Client Mute",
  2: "Router",
  3: "Router Client",
  4: "Repeater",
  5: "Tracker",
  6: "Sensor",
  7: "TAK",
  8: "Client Hidden",
  9: "Lost and Found",
  10: "TAK Tracker",
  11: "Router Late",
  12: "Client Base",
};
export const roleLabel = (role) => ROLE_NAMES[role] ?? `Role ${role}`;

const REBROADCAST_ALL = 0;
export const FIRMWARE_ANNOUNCE_SECS = 3 * 60 * 60; // default_node_info_broadcast_secs: what 0 means

// How often the node announces itself (its NodeInfo: name, short name and public key). The
// firmware won't go below an hour. Unset (0) means the firmware's 3 hours; this app sets 12.
export const DEFAULT_ANNOUNCE_SECS = 12 * 60 * 60;
export const ANNOUNCE_CHOICES = [
  { value: 60 * 60, label: "Every hour" },
  { value: 3 * 60 * 60, label: "Every 3 hours" },
  { value: 6 * 60 * 60, label: "Every 6 hours" },
  { value: 12 * 60 * 60, label: "Every 12 hours" },
  { value: 24 * 60 * 60, label: "Once a day" },
];

/** How an announce interval reads, including ones set by another app. */
export function announceLabel(secs) {
  const s = secs || FIRMWARE_ANNOUNCE_SECS;
  const choice = ANNOUNCE_CHOICES.find((c) => c.value === s);
  if (choice) return choice.label;
  if (s > 30 * 24 * 60 * 60) return "Hardly ever";
  if (s % (24 * 60 * 60) === 0) return `Every ${s / (24 * 60 * 60)} days`;
  if (s >= 60 * 60) return `Every ${+(s / (60 * 60)).toFixed(1)} hours`;
  return `Every ${Math.round(s / 60)} minutes`;
}

/** A role change keeps an interval chosen here and otherwise goes back to this app's default. */
const keptAnnounceSecs = (secs) => (ANNOUNCE_CHOICES.some((c) => c.value === secs) ? secs : DEFAULT_ANNOUNCE_SECS);
/** Roles the firmware marks as not taking messages (User.is_unmessagable). */
const UNMESSAGABLE_ROLES = new Set([ROLE.ROUTER, ROLE.ROUTER_LATE]);

/**
 * What to send to switch to `role`. The firmware installs a role's defaults when it's chosen but
 * never takes them back, so this resets what Router, Router Late and Client Hidden change: the
 * rebroadcast mode, the NodeInfo interval (to the one chosen in Settings, or the default) and the
 * "doesn't take messages" flag. The firmware then applies the new role's own defaults on top.
 * @returns {{ device: object, owner: object | null }}  owner is null when it needs no change
 */
export function roleChange(device, owner, role) {
  return {
    device: {
      ...device,
      role,
      rebroadcastMode: REBROADCAST_ALL,
      nodeInfoBroadcastSecs: keptAnnounceSecs(device.nodeInfoBroadcastSecs),
    },
    owner:
      owner?.isUnmessagable && !UNMESSAGABLE_ROLES.has(role)
        ? { longName: owner.longName, shortName: owner.shortName, isLicensed: owner.isLicensed, isUnmessagable: false }
        : null,
  };
}

export const presetLabel = (value) =>
  PRESET_CHOICES.find((p) => p.value === value)?.label.replace(/ \(.*\)$/, "") ?? PRESET_NAMES[value] ?? `Preset ${value}`;

/** Display name for a channel: its own name, or the preset name for an unnamed primary. */
export function channelName(ch, modemPreset) {
  const name = ch?.settings?.name;
  if (name) return name;
  if (!ch || ch.index === 0) return PRESET_NAMES[modemPreset ?? 0] ?? "Primary";
  return `Channel ${ch.index}`;
}

/**
 * Whether a channel uses a well-known key, so anyone on the frequency can read it:
 * no key, or a 1-byte key, which selects one of the published default keys.
 */
export const isPublicPsk = (psk) => !psk || psk.length <= 1;

// Friendly labels for the regions neighbors are most likely to need; the rest
// show their RegionCode name.
export const REGION_LABELS = {
  US: "United States (915 MHz)",
  EU_868: "Europe (868 MHz)",
  EU_433: "Europe (433 MHz)",
  ANZ: "Australia / New Zealand (915 MHz)",
  NZ_865: "New Zealand (865 MHz)",
  UA_868: "Ukraine (868 MHz)",
  IN: "India (865 MHz)",
  JP: "Japan (920 MHz)",
  KR: "Korea (920 MHz)",
  TW: "Taiwan (920 MHz)",
  CN: "China (470 MHz)",
  BR_902: "Brazil (902 MHz)",
};

export const PORTNUM_NODEINFO = 4;
export const PKI_UNKNOWN_PUBKEY = 35; // Routing_Error: the receiver doesn't know the sender's key

/**
 * Encodes a Meshtastic User (mesh.proto) as protobuf bytes: the payload of a NodeInfo
 * packet. The SDK ships the schemas but not the encoder, so this writes the few fields
 * a NodeInfo needs by hand. Takes the SDK's own User object (camelCase fields).
 */
export function encodeUser(u) {
  const out = [];
  const varint = (n) => {
    for (n >>>= 0; n > 0x7f; n >>>= 7) out.push((n & 0x7f) | 0x80);
    out.push(n);
  };
  const bytes = (field, b) => {
    if (!b?.length) return;
    varint((field << 3) | 2);
    varint(b.length);
    for (const x of b) out.push(x);
  };
  const num = (field, v) => {
    if (!v) return;
    varint(field << 3);
    varint(v);
  };
  const enc = new TextEncoder();
  bytes(1, u.id ? enc.encode(u.id) : null);
  bytes(2, u.longName ? enc.encode(u.longName) : null);
  bytes(3, u.shortName ? enc.encode(u.shortName) : null);
  num(5, u.hwModel);
  num(6, u.isLicensed ? 1 : 0);
  num(7, u.role);
  bytes(8, u.publicKey);
  if (u.isUnmessagable !== undefined) {
    varint(9 << 3); // optional bool: present even when false
    varint(u.isUnmessagable ? 1 : 0);
  }
  return Uint8Array.from(out);
}

// --- Backups ------------------------------------------------------------------------------------
// A backup is one JSON file: the firmware's files (its whole /meshdata tree: config
// with the private key, owner, channels, node list…) plus this app's chat history.

export const BACKUP_FORMAT = "neighborhood-mesh-backup";
export const BACKUP_VERSION = 1;
// The firmware file that holds the node's keys: a backup without it can't restore a node.
const REQUIRED_FILE = "prefs/config.proto";
// Relative paths only, plain names, no "." or ".." segments.
const SAFE_PATH = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;

export function bytesToBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/**
 * @param {{ files: Record<string, Uint8Array>, node: {num:number, longName?:string, shortName?:string},
 *           chat?: object, created?: number }} b
 */
export function makeBackup({ files, node, chat = {}, created = Date.now() }) {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created: new Date(created).toISOString(),
    node: { num: node.num >>> 0, id: nodeId(node.num), longName: node.longName ?? "", shortName: node.shortName ?? "" },
    files: Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, bytesToBase64(bytes)])),
    chat,
  };
}

/** Parses and checks a backup file's text. Throws an Error whose message can be shown as is. */
export function parseBackup(text) {
  const bad = (why) => new Error(`That isn't a usable node backup: ${why}.`);
  let b;
  try {
    b = JSON.parse(text);
  } catch {
    throw bad("it isn't a backup file from this app");
  }
  if (b?.format !== BACKUP_FORMAT) throw bad("it isn't a backup file from this app");
  if (!Number.isInteger(b.version) || b.version < 1) throw bad("it has no version");
  if (b.version > BACKUP_VERSION) throw new Error("That backup is from a newer version of this app. Update the app first.");
  if (!Number.isInteger(b.node?.num) || b.node.num <= 0) throw bad("it has no node number");
  if (!b.files || typeof b.files !== "object" || !(REQUIRED_FILE in b.files)) throw bad("it has no node keys");
  const files = {};
  for (const [path, data] of Object.entries(b.files)) {
    if (!SAFE_PATH.test(path) || typeof data !== "string") throw bad(`it has an unexpected file (${path})`);
    try {
      files[path] = base64ToBytes(data);
    } catch {
      throw bad(`a file is damaged (${path})`);
    }
  }
  const chat = b.chat && typeof b.chat === "object" && !Array.isArray(b.chat) ? b.chat : {};
  return {
    node: { num: b.node.num >>> 0, longName: String(b.node.longName ?? ""), shortName: String(b.node.shortName ?? "") },
    created: Number.isNaN(Date.parse(b.created)) ? null : Date.parse(b.created),
    files,
    chat,
  };
}

/** e.g. neighborhood-mesh-9cf4aaa9-2026-12-14.json */
export function backupFileName(num, date = new Date()) {
  const d = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return `neighborhood-mesh-${nodeId(num).slice(1)}-${d}.json`;
}

/** Removes the terminal color codes the firmware puts in its log lines. */
export const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

/** What a firmware log line says about the radio: "ok", "fail" or null (nothing). */
export function radioStatusFromLog(line) {
  if (/\binit success\b/.test(line)) return "ok";
  if (/\bNo \S+ radio\b/.test(line)) return "fail";
  return null;
}

/**
 * True for a packet our radio actually received. After a sync the firmware replays its
 * cached positions and telemetry as packets too, with no RSSI, made-up hop counts and the
 * old arrival time: they say nothing about when or how a node was last heard.
 */
export const heardOverTheAir = (mp) => Boolean(mp?.rxRssi);

/**
 * True if we could read the packet. One we can't (another channel's traffic, someone else's
 * DM) doesn't say who sent it, and the firmware doesn't keep such senders in its node list.
 */
export const isDecoded = (mp) => mp?.payloadVariant?.case === "decoded";

/**
 * Why a direct message to us arrived unreadable, or null if the packet isn't one. A DM on
 * channel 0 is PKI-encrypted. If we had no key for the sender, the firmware asks them for it,
 * so a resend works. If we had one, it didn't decrypt. Any other channel is one we don't have.
 */
export function unreadableDmReason(mp, myNum, haveTheirKey) {
  if (!mp || mp.to >>> 0 !== myNum >>> 0 || isDecoded(mp)) return null;
  if (mp.channel) return "no-channel";
  return haveTheirKey ? "key-mismatch" : "no-key";
}

const UNREADABLE_NOTES = {
  "no-key": "Couldn't read a message from them: this node didn't have their key yet. Ask them to send it again.",
  "key-mismatch": "Couldn't read a message from them: the key this node has for them didn't work. They may have reset their radio.",
  "no-channel": "Couldn't read a message from them: they sent it on a channel this node doesn't have.",
};

/** The note shown in a conversation for an unreadable direct message. */
export const unreadableNote = (reason) => UNREADABLE_NOTES[reason] ?? "Couldn't read a message from them.";

// --- Factory reset ------------------------------------------------------------------------------
/** What a factory reset keeps of the settings: only the USB adapter choice, which is about the stick, not the node. */
export const settingsAfterReset = (s) => (s?.adapterId ? { adapterId: s.adapterId } : {});

/** The storage keys a factory reset deletes: all of this app's ("nm."), except the settings, which it rewrites. */
export const keysErasedOnReset = (keys, settingsKey) => keys.filter((k) => k.startsWith("nm.") && k !== settingsKey);

// --- Channels -----------------------------------------------------------------------------------
// The firmware has 8 channel slots: 0 is the primary, 1-7 are secondary or disabled.
export const MAX_CHANNELS = 8;
export const CHANNEL_ROLE = { DISABLED: 0, PRIMARY: 1, SECONDARY: 2 };
export const MAX_CHANNEL_NAME_BYTES = 11; // ChannelSettings.name is char[12]

/**
 * Parses a channel key typed or pasted as base64 (standard or URL-safe, padding
 * optional), the way the Meshtastic apps read their key field. Standard keys are
 * 1 byte (Meshtastic's built-in keys; AQ== is the public default), 16 bytes (AES-128)
 * or 32 bytes (AES-256), but the firmware takes any length up to 32 and pads a short
 * key with zeros, and people do use short ones ("garden" is 4 bytes), so those are
 * accepted too: see isWeakKey. Throws an Error to show as is.
 */
export function parseChannelKey(text) {
  const t = String(text ?? "").trim().replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (!t) throw new Error("Enter the channel's key.");
  if (!/^[A-Za-z0-9+/]+$/.test(t) || t.length % 4 === 1) throw new Error("That key isn't valid base64.");
  let bytes;
  try {
    bytes = base64ToBytes(t + "=".repeat((4 - (t.length % 4)) % 4));
  } catch {
    throw new Error("That key isn't valid base64.");
  }
  if (bytes.length > MAX_KEY_BYTES) throw new Error(`A channel key is at most 32 bytes; that one is ${bytes.length}.`);
  return bytes;
}

const MAX_KEY_BYTES = 32;

/**
 * True for a key of 2-15 bytes: the firmware pads it with zeros to 16, so it has only
 * that many bytes of secret and is quick to guess. (1-byte keys are the built-in ones.)
 */
export const isWeakKey = (psk) => psk?.length > 1 && psk.length < 16;

/** A channel key for display: base64, or "none" for an unencrypted channel. */
export const channelKeyText = (psk) => (psk?.length ? bytesToBase64(psk) : "none");

/**
 * The key for a channel joined by password, made the way radios that join channels by
 * password do it: SHA-256 of the password's bytes, used as a 32-byte AES-256 key. Those
 * radios hash at most 32 bytes, so checkChannelPassword refuses longer passwords rather
 * than cutting them silently.
 */
export async function passwordToKey(password) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password)));
}

export const MAX_PASSWORD_BYTES = 32;

/** Checks a channel password (used exactly as typed); returns what's wrong, or null. */
export function checkChannelPassword(password) {
  if (!password) return "Enter the channel's password.";
  if (byteLength(password) > MAX_PASSWORD_BYTES) return `Use at most ${MAX_PASSWORD_BYTES} characters.`;
  return null;
}

/** Checks a new channel's name; returns what's wrong, or null. */
export function checkChannelName(name, takenNames = []) {
  const n = String(name ?? "").trim();
  if (!n) return "Enter a name for the channel.";
  if (byteLength(n) > MAX_CHANNEL_NAME_BYTES) return `Use at most ${MAX_CHANNEL_NAME_BYTES} characters.`;
  if (takenNames.includes(n)) return "You already have a channel with that name.";
  return null;
}

/** The first free secondary slot (1-7) in a Map of index -> Channel, or -1 if all are used. */
export function freeChannelIndex(channels) {
  for (let i = 1; i < MAX_CHANNELS; i++) {
    const role = channels.get(i)?.role ?? CHANNEL_ROLE.DISABLED;
    if (role === CHANNEL_ROLE.DISABLED) return i;
  }
  return -1;
}
