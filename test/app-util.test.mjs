import { readTree, replaceTree } from "../web/node-files.js";
import { MeshDevice } from "@meshtastic/core";
import test from "node:test";
import assert from "node:assert/strict";
import {
  BROADCAST,
  byteLength,
  channelName,
  clampBytes,
  convKeyFor,
  hopsLabel,
  isDefaultName,
  isPublicPsk,
  nodeId,
  parseConvKey,
  channelKeyText,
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
  announceLabel,
  settingsAfterReset,
  parseChannelKey,
  passwordToKey,
  radioStatusFromLog,
  stripAnsi,
  backupFileName,
  encodeUser,
  makeBackup,
  parseBackup,
  PORTNUM_NODEINFO,
  PRESET_CHOICES,
  presetLabel,
  DEFAULT_MODEM_PRESET,
  relTime,
  routingReason,
  suggestShortName,
} from "../web/app-util.js";
import { createStore } from "../web/app-store.js";

test("clampBytes never splits a multi-byte character", () => {
  assert.equal(clampBytes("hello", 3), "hel");
  assert.equal(clampBytes("héllo", 2), "h"); // é is 2 bytes: doesn't fit after h
  assert.equal(clampBytes("😀ab", 4), "😀");
  assert.equal(clampBytes("😀ab", 3), "");
  assert.equal(byteLength(clampBytes("Ünïcödé name that is long", 24)) <= 24, true);
});

test("nodeId pads and handles unsigned numbers", () => {
  assert.equal(nodeId(0x93052950), "!93052950");
  assert.equal(nodeId(0x1), "!00000001");
  assert.equal(nodeId(-1), "!ffffffff");
});

test("isDefaultName spots the firmware default", () => {
  assert.equal(isDefaultName("Meshtastic 2950"), true);
  assert.equal(isDefaultName("Meshtastic 99e4"), true);
  assert.equal(isDefaultName(""), true);
  assert.equal(isDefaultName(undefined), true);
  assert.equal(isDefaultName("Sam on Elm"), false);
});

test("suggestShortName uses initials or the first letters", () => {
  assert.equal(suggestShortName("Sam on Elm St"), "SOES");
  assert.equal(suggestShortName("Marigold"), "MARI");
  assert.equal(suggestShortName("  "), "");
  assert.equal(suggestShortName("a b c d e f"), "ABCD");
});

test("convKeyFor groups broadcasts by channel and DMs by the other node", () => {
  const me = 0x93052950;
  assert.equal(convKeyFor({ from: 5, to: BROADCAST, channel: 0 }, me), "ch:0");
  assert.equal(convKeyFor({ from: me, to: BROADCAST, channel: 2 }, me), "ch:2");
  assert.equal(convKeyFor({ from: 5, to: me, channel: 0 }, me), "dm:5");
  assert.equal(convKeyFor({ from: me, to: 5, channel: 0 }, me), "dm:5");
  // the SDK can hand numbers back signed
  assert.equal(convKeyFor({ from: me | 0, to: 7, channel: 0 }, me), "dm:7");
  assert.deepEqual(parseConvKey("dm:5"), { kind: "dm", num: 5 });
});

test("relTime reads naturally", () => {
  const now = 1_000_000_000_000;
  assert.equal(relTime(0, now), "never");
  assert.equal(relTime(now - 10_000, now), "just now");
  assert.equal(relTime(now - 5 * 60_000, now), "5 min ago");
  assert.equal(relTime(now - 3 * 3600_000, now), "3 h ago");
  assert.equal(relTime(now - 26 * 3600_000, now), "yesterday");
  assert.equal(relTime(now - 4 * 86400_000, now), "4 days ago");
});

test("hopsLabel and routingReason", () => {
  assert.equal(hopsLabel(undefined), "");
  assert.equal(hopsLabel(0), "direct");
  assert.equal(hopsLabel(1), "1 hop away");
  assert.equal(hopsLabel(3), "3 hops away");
  assert.equal(routingReason({ id: 1, error: 5 }), "no one acknowledged it");
  assert.equal(routingReason({ id: 1, error: 99 }), "error 99");
  assert.equal(routingReason(new Error("boom")), "boom");
});

test("channelName and isPublicPsk", () => {
  assert.equal(channelName(undefined, 0), "LongFast");
  assert.equal(channelName({ index: 0, settings: { name: "" } }, 4), "MediumFast");
  assert.equal(channelName({ index: 0, settings: { name: "Elm St" } }, 0), "Elm St");
  assert.equal(channelName({ index: 2, settings: {} }, 0), "Channel 2");
  assert.equal(isPublicPsk(new Uint8Array([1])), true);
  assert.equal(isPublicPsk(new Uint8Array(0)), true);
  assert.equal(isPublicPsk(new Uint8Array(16)), false);
});

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) };
}

test("store dedupes, tracks unread, and survives a reload", () => {
  const storage = memoryStorage();
  const s = createStore(42, storage);
  assert.equal(s.add("ch:0", { id: 1, from: 7, text: "hi", ts: 10, mine: false }), true);
  assert.equal(s.add("ch:0", { id: 1, from: 7, text: "hi", ts: 10, mine: false }), false);
  s.add("ch:0", { id: 2, from: 42, text: "hey", ts: 11, mine: true, status: "sending" });
  assert.equal(s.unread("ch:0"), 1); // our own message never counts
  s.markRead("ch:0");
  assert.equal(s.unread("ch:0"), 0);
  s.updateMine("ch:0", 2, { status: "delivered" });
  assert.equal(s.lastMessage("ch:0").status, "delivered");
  s.add("dm:7", { id: 3, from: 42, text: "pending", ts: 12, mine: true, status: "sending" });
  s.saveNow();

  const again = createStore(42, storage);
  assert.deepEqual(again.convKeys().sort(), ["ch:0", "dm:7"]);
  assert.equal(again.lastMessage("dm:7").status, "unknown"); // no answer will come after a reload
  assert.equal(createStore(43, storage).convKeys().length, 0); // other identity, other history
});

test("store caps each conversation", () => {
  const s = createStore(1, memoryStorage());
  for (let i = 0; i < 350; i++) s.add("ch:0", { id: i, from: 2, text: String(i), ts: i, mine: false });
  assert.equal(s.messages("ch:0").length, 300);
  assert.equal(s.messages("ch:0")[0].text, "50");
});

test("preset choices and labels", () => {
  assert.equal(presetLabel(4), "Medium Fast");
  assert.equal(presetLabel(0), "Long Fast"); // the "(Meshtastic default)" note is for the menu only
  assert.equal(presetLabel(2), "VeryLongSlow"); // deprecated, not offered, still named
  assert.equal(PRESET_CHOICES.some((p) => p.value === 2), false);
  assert.equal(new Set(PRESET_CHOICES.map((p) => p.value)).size, PRESET_CHOICES.length);
});

// Wraps bytes in a protobuf length-delimited field.
function field(num, bytes) {
  const out = [];
  const varint = (n) => {
    for (; n > 0x7f; n >>>= 7) out.push((n & 0x7f) | 0x80);
    out.push(n);
  };
  varint((num << 3) | 2);
  varint(bytes.length);
  return Uint8Array.from([...out, ...bytes]);
}
const fixed32 = (num, v) => Uint8Array.from([(num << 3) | 5, v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24]);
const cat = (...parts) => Uint8Array.from(parts.flatMap((p) => [...p]));

test("encodeUser output decodes as a User in the real SDK", async () => {
  const user = {
    id: "!9cf4aaa9",
    longName: "qwakstick ✓", // multi-byte UTF-8
    shortName: "qstk",
    hwModel: 37, // PORTDUINO
    role: 0,
    publicKey: Uint8Array.from({ length: 32 }, (_, i) => i * 7),
    isUnmessagable: false,
  };
  // FromRadio{ packet: MeshPacket{ from, to, decoded: Data{ portnum: NODEINFO, payload }, id } }
  const data = cat(Uint8Array.of(0x08, PORTNUM_NODEINFO), field(2, encodeUser(user)));
  const packet = cat(fixed32(1, 0x9cf4aaa9), fixed32(2, 0xffffffff), field(4, data), fixed32(6, 0x1234));
  const fromRadio = field(2, packet);

  let enqueue;
  const transport = {
    toDevice: new WritableStream({ write() {} }),
    fromDevice: new ReadableStream({ start: (c) => void (enqueue = (d) => c.enqueue(d)) }),
    async disconnect() {},
  };
  const device = new MeshDevice(transport);
  const got = new Promise((resolve) => device.events.onUserPacket.subscribe((p) => resolve(p.data)));
  enqueue({ type: "packet", data: fromRadio });
  const decoded = await Promise.race([got, new Promise((_, rej) => setTimeout(() => rej(new Error("no User decoded")), 2000))]);

  assert.equal(decoded.id, user.id);
  assert.equal(decoded.longName, user.longName);
  assert.equal(decoded.shortName, user.shortName);
  assert.equal(decoded.hwModel, user.hwModel);
  assert.equal(decoded.role, 0);
  assert.deepEqual([...decoded.publicKey], [...user.publicKey]);
  assert.equal(decoded.isUnmessagable, false);
  assert.equal(decoded.isLicensed, false);
});

test("encodeUser skips empty fields", () => {
  assert.deepEqual([...encodeUser({ shortName: "ab" })], [0x1a, 2, 0x61, 0x62]);
});

// --- Backups ---

const sampleFiles = () => ({
  "prefs/config.proto": Uint8Array.from({ length: 300 }, (_, i) => (i * 31) & 0xff),
  "prefs/nodes.proto": new Uint8Array(0),
  "oem/mac": Uint8Array.of(1, 2, 3),
});

test("a backup survives JSON and parses back to the same files", () => {
  const chat = { "ch:0": { messages: [{ id: 1, text: "hi" }], lastRead: 0 } };
  const b = makeBackup({ files: sampleFiles(), node: { num: 0x9cf4aaa9, longName: "qwakstick", shortName: "qstk" }, chat, created: 0 });
  assert.equal(b.node.id, "!9cf4aaa9");
  const back = parseBackup(JSON.stringify(b));
  assert.equal(back.node.num, 0x9cf4aaa9);
  assert.equal(back.node.longName, "qwakstick");
  assert.equal(back.created, 0);
  assert.deepEqual(back.chat, chat);
  for (const [path, bytes] of Object.entries(sampleFiles())) assert.deepEqual([...back.files[path]], [...bytes], path);
});

test("parseBackup refuses files that aren't usable backups", () => {
  const good = () => makeBackup({ files: sampleFiles(), node: { num: 5 } });
  const refuse = (mutate, re) => {
    const b = good();
    mutate(b);
    assert.throws(() => parseBackup(JSON.stringify(b)), re);
  };
  assert.throws(() => parseBackup("not json"), /isn't a backup file/);
  refuse((b) => (b.format = "something-else"), /isn't a backup file/);
  refuse((b) => (b.version = 99), /newer version/);
  refuse((b) => delete b.version, /no version/);
  refuse((b) => (b.node.num = 0), /no node number/);
  refuse((b) => delete b.files["prefs/config.proto"], /no node keys/);
  refuse((b) => (b.files["../escape"] = "AA=="), /unexpected file/);
  refuse((b) => (b.files["prefs/../../x"] = "AA=="), /unexpected file/);
  refuse((b) => (b.files["/abs"] = "AA=="), /unexpected file/);
  refuse((b) => (b.files["prefs/."] = "AA=="), /unexpected file/);
  refuse((b) => (b.files["prefs/nodes.proto"] = "%%%"), /damaged/);
});

test("backupFileName", () => {
  assert.equal(backupFileName(0x9cf4aaa9, new Date(2026, 11, 4)), "neighborhood-mesh-9cf4aaa9-2026-12-04.json");
});

// A small stand-in for the Emscripten FS calls node-files.js uses.
function fakeFS(initial = {}) {
  const dirs = new Set(["/meshdata"]);
  const files = new Map();
  const parent = (p) => p.slice(0, p.lastIndexOf("/"));
  const put = (p, bytes) => {
    for (let d = parent(p); d && !dirs.has(d); d = parent(d)) dirs.add(d);
    files.set(p, Uint8Array.from(bytes));
  };
  for (const [p, b] of Object.entries(initial)) put(`/meshdata/${p}`, b);
  return {
    files,
    dirs,
    readdir: (d) => [".", "..", ...[...dirs, ...files.keys()].filter((p) => parent(p) === d).map((p) => p.slice(d.length + 1))],
    stat: (p) => ({ mode: dirs.has(p) ? 1 : 0 }),
    isDir: (mode) => mode === 1,
    readFile: (p) => Uint8Array.from(files.get(p)),
    writeFile: (p, b) => {
      if (!dirs.has(parent(p))) throw new Error(`ENOENT ${p}`);
      files.set(p, Uint8Array.from(b));
    },
    unlink: (p) => files.delete(p),
    rmdir: (p) => {
      if ([...dirs, ...files.keys()].some((x) => parent(x) === p)) throw new Error(`ENOTEMPTY ${p}`);
      dirs.delete(p);
    },
    mkdir: (p) => dirs.add(p),
    analyzePath: (p) => ({ exists: dirs.has(p) || files.has(p) }),
  };
}

test("readTree reads every file under /meshdata with relative paths", () => {
  const FS = fakeFS(sampleFiles());
  const tree = readTree(FS);
  assert.deepEqual(Object.keys(tree).sort(), ["oem/mac", "prefs/config.proto", "prefs/nodes.proto"]);
  assert.deepEqual([...tree["oem/mac"]], [1, 2, 3]);
});

test("replaceTree swaps the whole tree, removing files the backup doesn't have", () => {
  const FS = fakeFS({ "prefs/config.proto": [9], "prefs/old.proto": [9], "stale/deep/file": [9] });
  replaceTree(FS, sampleFiles());
  assert.deepEqual(Object.keys(readTree(FS)).sort(), ["oem/mac", "prefs/config.proto", "prefs/nodes.proto"]);
  assert.equal(FS.dirs.has("/meshdata/stale"), false);
  assert.deepEqual([...readTree(FS)["prefs/config.proto"]], [...sampleFiles()["prefs/config.proto"]]);
});

test("radio status is read from colored firmware log lines", () => {
  const warn = "\x1b[0m\x1b[33mWARN  \x1b[0m| 00:29:52 9.192 \x1b[33mNo sx1262 radio";
  const ok = "\x1b[0m\x1b[32mINFO  \x1b[0m| 00:29:43 0.122 \x1b[32msx1262 init success";
  assert.equal(radioStatusFromLog(stripAnsi(warn)), "fail");
  assert.equal(radioStatusFromLog(stripAnsi(ok)), "ok");
  assert.equal(radioStatusFromLog(stripAnsi("\x1b[34mDEBUG | Start meshradio init")), null);
  assert.equal(stripAnsi(warn), "WARN  | 00:29:52 9.192 No sx1262 radio");
});

// --- Channels ---

test("parseChannelKey accepts 1, 16 and 32 byte keys in base64", () => {
  assert.deepEqual([...parseChannelKey("AQ==")], [1]);
  assert.deepEqual([...parseChannelKey("  AQ  ")], [1]); // padding optional, spaces trimmed
  const k32 = "+++/+++/+++/+++/+++/+++/+++/+++/+++/+++/AQI="; // made up; has + and / for the URL-safe case
  assert.equal(parseChannelKey(k32).length, 32);
  assert.equal(parseChannelKey(k32.replace(/\+/g, "-").replace(/\//g, "_")).length, 32); // URL-safe
  assert.equal(parseChannelKey("AAAAAAAAAAAAAAAAAAAAAA==").length, 16);
});

test("parseChannelKey takes short keys the way the Meshtastic apps do", () => {
  // "garden" read as base64 (the last 4 bits are dropped) is 4 bytes; the firmware pads it to 16.
  assert.deepEqual([...parseChannelKey("garden")], [0x81, 0xaa, 0xdd, 0x7a]);
  assert.deepEqual([...parseChannelKey("gardeg==")], [0x81, 0xaa, 0xdd, 0x7a]); // how apps show it afterwards
  assert.equal(parseChannelKey("AAAA").length, 3);
  assert.equal(parseChannelKey("A".repeat(40)).length, 30); // padded to 32 by the firmware
});

test("parseChannelKey explains what's wrong", () => {
  assert.throws(() => parseChannelKey(""), /Enter the channel's key/);
  assert.throws(() => parseChannelKey("not base64!"), /isn't valid base64/);
  assert.throws(() => parseChannelKey("A"), /isn't valid base64/);
  assert.throws(() => parseChannelKey("A".repeat(44)), /at most 32 bytes; that one is 33/);
});

test("isWeakKey flags 2-15 byte keys only", () => {
  assert.equal(isWeakKey(Uint8Array.of(1)), false); // built-in key
  assert.equal(isWeakKey(new Uint8Array(4)), true);
  assert.equal(isWeakKey(new Uint8Array(15)), true);
  assert.equal(isWeakKey(new Uint8Array(16)), false);
  assert.equal(isWeakKey(new Uint8Array(24)), false);
  assert.equal(isWeakKey(undefined), false);
});

test("channelKeyText shows base64, or none for no encryption", () => {
  assert.equal(channelKeyText(Uint8Array.of(1)), "AQ==");
  assert.equal(channelKeyText(new Uint8Array(0)), "none");
  assert.equal(channelKeyText(undefined), "none");
});

test("checkChannelName", () => {
  assert.match(checkChannelName("   "), /Enter a name/);
  assert.match(checkChannelName("TwelveChars!"), /at most 11/);
  assert.equal(checkChannelName("ElevenChars"), null);
  assert.match(checkChannelName("ÉlmStreet✓"), /at most 11/); // 11 characters, 14 bytes
  assert.match(checkChannelName("MediumFast", ["MediumFast", "Elm"]), /already have/);
  assert.equal(checkChannelName("  Elm2 ", ["Elm"]), null);
});

test("freeChannelIndex finds the first disabled secondary slot", () => {
  const chans = (roles) => new Map(roles.map((role, index) => [index, { index, role }]));
  assert.equal(freeChannelIndex(chans([1, 0, 0, 0, 0, 0, 0, 0])), 1);
  assert.equal(freeChannelIndex(chans([1, 2, 0, 2, 0, 0, 0, 0])), 2);
  assert.equal(freeChannelIndex(new Map([[0, { index: 0, role: 1 }]])), 1); // missing slots count as free
  assert.equal(freeChannelIndex(chans([1, 2, 2, 2, 2, 2, 2, 2])), -1);
});

test("passwordToKey is SHA-256 of the password, as password-channel radios make it", async () => {
  // Expected values from Python's hashlib, not from this code.
  assert.equal(channelKeyText(await passwordToKey("marigold gate")), "yF0ngd3zqIdGxQBfgpMAlSUDjzDWcixFtUA4Hfkykl4=");
  assert.equal(channelKeyText(await passwordToKey("café")), "hQ99xDkQ/4kPiHnA7Sb+aXyToGetk6fVD0ZqcCipv04="); // UTF-8
  assert.equal((await passwordToKey("x")).length, 32);
});

test("checkChannelPassword", () => {
  assert.match(checkChannelPassword(""), /Enter the channel's password/);
  assert.equal(checkChannelPassword(" spaces count "), null);
  assert.equal(checkChannelPassword("x".repeat(32)), null);
  assert.match(checkChannelPassword("x".repeat(33)), /at most 32/);
  assert.match(checkChannelPassword("é".repeat(17)), /at most 32/); // 34 bytes
});

// --- Factory reset ---

test("replaceTree with no files empties the node's tree, as a factory reset does", () => {
  const FS = fakeFS({ ...sampleFiles(), "prefs/channels.proto": [7], "prefs/transmit_history.dat": [8] });
  replaceTree(FS, {});
  assert.deepEqual(readTree(FS), {});
  assert.deepEqual([...FS.dirs].filter((d) => d !== "/meshdata"), []); // no empty folders left either
});

test("a factory reset keeps only the USB adapter choice", () => {
  assert.deepEqual(
    settingsAfterReset({
      adapterId: "meshstick",
      setupDone: true,
      pendingOwner: { longName: "x" },
      announce: true,
      announceDefaulted: true, // a new node gets the default announce interval again
    }),
    { adapterId: "meshstick" },
  );
  assert.deepEqual(settingsAfterReset({ setupDone: true }), {});
  assert.deepEqual(settingsAfterReset(undefined), {});
});

test("a factory reset deletes all of the app's storage keys but the settings", () => {
  const keys = ["nm.v1.settings", "nm.v1.chat.1", "nm.v1.chat.305419896", "nm.manual", "nm.restore", "other.app"];
  assert.deepEqual(keysErasedOnReset(keys, "nm.v1.settings"), [
    "nm.v1.chat.1",
    "nm.v1.chat.305419896",
    "nm.manual",
    "nm.restore",
  ]);
});

test("new nodes start on Medium Fast", () => {
  assert.equal(presetLabel(DEFAULT_MODEM_PRESET), "Medium Fast");
  assert.ok(PRESET_CHOICES.some((p) => p.value === DEFAULT_MODEM_PRESET));
});

test("only packets with an RSSI count as heard; the firmware's replays have none", () => {
  assert.equal(heardOverTheAir({ rxRssi: -97, rxSnr: 6.5 }), true);
  assert.equal(heardOverTheAir({ rxRssi: 0, rxTime: 0, hopStart: 3, hopLimit: 3 }), false); // replayed telemetry
  assert.equal(heardOverTheAir({}), false);
});

test("only packets we could read count toward the people list", () => {
  assert.equal(isDecoded({ payloadVariant: { case: "decoded", value: {} } }), true);
  assert.equal(isDecoded({ payloadVariant: { case: "encrypted", value: new Uint8Array(8) } }), false);
  assert.equal(isDecoded({}), false);
});

test("a direct message to us that we couldn't read gets a note saying why", () => {
  const me = 0x12345678;
  const enc = (fields) => ({ from: 0x0badcafe, to: me, channel: 0, payloadVariant: { case: "encrypted", value: new Uint8Array(8) }, ...fields });
  assert.equal(unreadableDmReason(enc(), me, false), "no-key");
  assert.equal(unreadableDmReason(enc(), me, true), "key-mismatch");
  assert.equal(unreadableDmReason(enc({ channel: 0x80 }), me, true), "no-channel");
  // Not a DM to us, or one we read: no note.
  assert.equal(unreadableDmReason(enc({ to: 0xffffffff }), me, false), null);
  assert.equal(unreadableDmReason(enc({ to: 0x0000beef }), me, false), null);
  assert.equal(unreadableDmReason(enc({ payloadVariant: { case: "decoded", value: {} } }), me, false), null);
  assert.equal(unreadableDmReason(undefined, me, false), null);
  for (const reason of ["no-key", "key-mismatch", "no-channel"]) assert.match(unreadableNote(reason), /^Couldn't read a message from them: /);
  assert.match(unreadableNote("something-new"), /Couldn't read/);
});

test("the role list starts with Client and uses the firmware's numbers", () => {
  assert.equal(ROLE_CHOICES[0].value, ROLE.CLIENT);
  assert.deepEqual(
    ROLE_CHOICES.map((r) => r.value),
    [0, 1, 8, 11, 2],
  );
  for (const r of ROLE_CHOICES) {
    assert.equal(roleLabel(r.value), r.label);
    assert.ok(r.help.length > 20);
  }
  assert.equal(roleLabel(5), "Tracker");
  assert.equal(roleLabel(99), "Role 99");
});

test("a role change resets what earlier roles left behind", () => {
  const device = { role: ROLE.ROUTER, rebroadcastMode: 5, nodeInfoBroadcastSecs: 4294967295, ledHeartbeatDisabled: true };
  const router = { longName: "Garden Gate", shortName: "GG", isLicensed: false, isUnmessagable: true };
  const toClient = roleChange(device, router, ROLE.CLIENT);
  assert.deepEqual(toClient.device, { role: 0, rebroadcastMode: 0, nodeInfoBroadcastSecs: 43200, ledHeartbeatDisabled: true });
  assert.deepEqual(toClient.owner, { longName: "Garden Gate", shortName: "GG", isLicensed: false, isUnmessagable: false });
  // Router to Router Late keeps the flag: the firmware sets it for both.
  assert.equal(roleChange(device, router, ROLE.ROUTER_LATE).owner, null);
  // Nothing to clear.
  assert.equal(roleChange({ role: 0 }, { longName: "A", shortName: "A" }, ROLE.CLIENT_MUTE).owner, null);
  assert.equal(roleChange({ role: 0 }, undefined, ROLE.CLIENT_MUTE).owner, null);
  // An announce interval chosen in Settings survives a role change.
  assert.equal(roleChange({ role: 0, nodeInfoBroadcastSecs: 6 * 3600 }, undefined, ROLE.CLIENT_MUTE).device.nodeInfoBroadcastSecs, 21600);
});

test("announce intervals read plainly, whoever set them", () => {
  assert.equal(DEFAULT_ANNOUNCE_SECS, 12 * 3600);
  assert.ok(ANNOUNCE_CHOICES.some((c) => c.value === DEFAULT_ANNOUNCE_SECS));
  assert.ok(ANNOUNCE_CHOICES.every((c) => c.value >= 3600)); // the firmware's minimum
  assert.equal(announceLabel(0), "Every 3 hours"); // unset: the firmware default
  assert.equal(announceLabel(43200), "Every 12 hours");
  assert.equal(announceLabel(86400), "Once a day");
  assert.equal(announceLabel(2 * 86400), "Every 2 days");
  assert.equal(announceLabel(9000), "Every 2.5 hours");
  assert.equal(announceLabel(4294967295), "Hardly ever");
});

test("the To field finds a node by ID, listed suggestion or name", () => {
  const me = 0x12345678;
  const nodes = [
    { num: 0x0badcafe, longName: "Garden Gate", shortName: "GG" },
    { num: 0x0000beef, longName: "Elm Street", shortName: "ELM" },
    { num: 0x00c0ffee, longName: "Elm Street", shortName: "ELM2" },
    { num: 0x00001234, longName: "deadbeef", shortName: "DB" },
    { num: me, longName: "Me", shortName: "ME" },
  ];
  const find = (t) => resolveRecipient(t, nodes, me);
  assert.deepEqual(find("!0badcafe"), { num: 0x0badcafe });
  assert.deepEqual(find(" 0BADCAFE "), { num: 0x0badcafe });
  assert.deepEqual(find(recipientLabel(0x0badcafe, "Garden Gate")), { num: 0x0badcafe });
  assert.deepEqual(find("garden gate"), { num: 0x0badcafe });
  assert.deepEqual(find("gg"), { num: 0x0badcafe });
  // An ID not heard yet is still allowed.
  assert.deepEqual(find("!a1b2c3d4"), { num: 0xa1b2c3d4 });
  // A listed suggestion settles which of two same-named nodes.
  assert.deepEqual(find("Elm Street (!00c0ffee)"), { num: 0x00c0ffee });
  assert.match(find("Elm Street").error, /More than one node/);
  // A name that looks like an ID is a name; with "!" it's an ID.
  assert.deepEqual(find("deadbeef"), { num: 0x1234 });
  assert.deepEqual(find("!deadbeef"), { num: 0xdeadbeef });
  assert.match(find("Nobody").error, /No node called/);
  assert.match(find("").error, /Enter a name/);
  assert.match(find("!ffffffff").error, /isn't a node/);
  assert.match(find("me").error, /this node/);
  assert.equal(recipientLabel(0x0badcafe), "!0badcafe");
});
