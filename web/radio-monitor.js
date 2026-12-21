// What the radio hears and sends, read from the firmware's debug log. The log has every
// frame: damaged ones, repeats, and packets between other nodes, none of which the API
// passes on to the app. The formats are the pinned firmware's (printPacket() in
// RadioInterface.cpp and the lines below); test/radio-monitor.test.mjs holds real ones.

// --- Presets and signal quality -------------------------------------------------------------
// modemPresetToParams() in the firmware's MeshRadio.h, for the sub-GHz regions.
const PRESET_PARAMS = {
  0: { sf: 11, bw: 250, cr: 5 }, // Long Fast
  1: { sf: 12, bw: 125, cr: 8 }, // Long Slow
  3: { sf: 10, bw: 250, cr: 5 }, // Medium Slow
  4: { sf: 9, bw: 250, cr: 5 }, // Medium Fast
  5: { sf: 8, bw: 250, cr: 5 }, // Short Slow
  6: { sf: 7, bw: 250, cr: 5 }, // Short Fast
  7: { sf: 11, bw: 125, cr: 8 }, // Long Moderate
  8: { sf: 7, bw: 500, cr: 5 }, // Short Turbo
  9: { sf: 11, bw: 500, cr: 8 }, // Long Turbo
};
// The lowest SNR the SX1262 can decode at each spreading factor (Semtech datasheet).
const SNR_LIMIT = { 7: -7.5, 8: -10, 9: -12.5, 10: -15, 11: -17.5, 12: -20 };

/** { sf, bw (kHz), cr (4/cr) } for a modem preset, or null if unknown. */
export const presetParams = (preset) => PRESET_PARAMS[preset] ?? null;

/** The lowest SNR (dB) a preset can decode, or null if unknown. */
export const snrLimit = (preset) => SNR_LIMIT[PRESET_PARAMS[preset]?.sf] ?? null;

/** How far a packet's SNR is above what the preset can decode: { label, kind, margin } or null. */
export function signalQuality(snr, preset) {
  const limit = snrLimit(preset);
  if (snr == null || limit == null) return null;
  const margin = snr - limit;
  if (margin >= 10) return { label: "Strong", kind: "ok", margin };
  if (margin >= 5) return { label: "Good", kind: "ok", margin };
  if (margin >= 0) return { label: "Weak", kind: "warn", margin };
  return { label: "Very weak", kind: "err", margin };
}

// --- Packet types --------------------------------------------------------------------------------
const PORT_LABELS = {
  1: "Text",
  2: "Remote hardware",
  3: "Position",
  4: "Node info",
  5: "Routing",
  6: "Admin",
  7: "Text",
  8: "Waypoint",
  9: "Audio",
  10: "Detection sensor",
  11: "Alert",
  12: "Key verification",
  13: "Remote shell",
  32: "Reply",
  33: "IP tunnel",
  34: "Paxcounter",
  35: "Store and forward",
  36: "Node status",
  64: "Serial",
  65: "Store and forward",
  66: "Range test",
  67: "Telemetry",
  68: "ZPS",
  69: "Simulator",
  70: "Traceroute",
  71: "Neighbor info",
  72: "ATAK",
  73: "Map report",
  74: "Power stress",
  75: "LoRaWAN bridge",
  76: "Reticulum",
  77: "Cayenne",
  112: "Group alarm",
  256: "Private app",
  257: "ATAK forwarder",
};
export const portLabel = (portnum) => PORT_LABELS[portnum] ?? `Port ${portnum}`;

// --- Parsing one log line -----------------------------------------------------------------------
// "DEBUG | 03:07:01 30.517 [RadioIf] Lora RX (id=0x… fr=0x… to=0x…, transport = 0, WantAck=0, HopLim=2
// Ch=0x80 encrypted len=59 rxSNR=-2.5 rxRSSI=-108 hopStart=7 relay=0xb4)"
const PACKET_LINE = /\] (.+?) \((?:maybe )?id=0x([0-9a-f]+) (.*)\)\s*$/;
const FIELD = /\b(fr|to|HopLim|Ch|Portnum|len|rxSNR|rxRSSI|hopStart|relay|requestId)=([^\s,)]+)/g;
const PACKET_KINDS = [
  ["Lora RX", "rx"],
  ["Ignore received packet due to error", "bad"],
  ["decoded message", "decoded"],
  ["packet decoding failed or skipped", "undecodable"],
  ["Ignore dupe incoming msg", "dupe"],
  ["Started Tx", "tx"],
];
const num = (v) => (v.startsWith("0x") ? parseInt(v, 16) : Number(v));

/**
 * What a firmware log line says about the radio, or null. Packet lines give
 * { kind, id, from, to, ch, hopLimit, hopStart, relay, portnum, len, snr, rssi, encrypted, pki, requestId, error };
 * kind is one of PACKET_KINDS, or "other" for other packet lines that name a port.
 */
export function parseLogLine(line) {
  if (!line.includes("=") && !line.includes(" dBm")) return null; // most lines: no need for the regexes
  const p = PACKET_LINE.exec(line);
  if (p) {
    const [, prefix, id, rest] = p;
    const kind = PACKET_KINDS.find(([start]) => prefix.startsWith(start))?.[1] ?? "other";
    const f = {};
    for (const [, k, v] of rest.matchAll(FIELD)) f[k] = k === "requestId" ? v : num(v); // requestId is bare hex
    if (kind === "other" && f.Portnum == null) return null;
    return {
      kind,
      id: parseInt(id, 16) >>> 0,
      from: f.fr >>> 0,
      to: f.to >>> 0,
      ch: f.Ch,
      hopLimit: f.HopLim,
      hopStart: f.hopStart ?? 0, // printed only when set
      relay: f.relay ?? 0,
      portnum: f.Portnum,
      len: f.len,
      snr: f.rxSNR,
      rssi: f.rxRSSI,
      encrypted: /\bencrypted\b/.test(rest),
      pki: /\bPKI\b/.test(rest),
      requestId: f.requestId != null,
      error: kind === "bad" ? Number(/error=(-?\d+)/.exec(prefix)?.[1]) : undefined,
    };
  }
  let m;
  if ((m = /Send: air_util_tx=([\d.]+), channel_utilization=([\d.]+)/.exec(line)))
    return { kind: "util", airUtilTx: Number(m[1]), channelUtil: Number(m[2]) };
  // Logged only when the radio really sampled it; local stats report a default (-120) until then.
  if ((m = /Noise floor: (-?\d+) dBm \(samples: (\d+), latest: (-?\d+) dBm\)/.exec(line)))
    return { kind: "noise", average: Number(m[1]), samples: Number(m[2]), latest: Number(m[3]) };
  if ((m = /Radio freq=([\d.]+)/.exec(line))) return { kind: "freq", mhz: Number(m[1]) };
  if ((m = /Final Tx power: (-?\d+) dBm/.exec(line))) return { kind: "power", dbm: Number(m[1]) };
  if ((m = /Set radio: region=(\w+), name=(\w+), config=(\d+), ch=(\d+)/.exec(line)))
    return { kind: "radio", region: m[1], presetName: m[2], preset: Number(m[3]), slot: Number(m[4]) + 1 };
  return null;
}

// --- The monitor ----------------------------------------------------------------------------------
/** The node that last transmitted a frame: its sender if heard directly, else the relay's last byte. */
function lastHop(row) {
  if (!row.hopStart) return null; // firmware before 2.3 sends no relay byte
  const direct = row.hopStart === row.hopLimit;
  const byte = row.relay || (direct ? row.from & 0xff : 0);
  return byte ? { byte, num: direct ? row.from : null } : null;
}

/**
 * Keeps what the radio heard and sent this session. Feed it every firmware log line.
 * @param {object} [o]
 * @param {() => number|null} [o.myNum]  our node number, to tell our sends from relays
 * @param {number} [o.maxRows]  frames kept for the list
 * @param {number} [o.recentMs]  how far back recent() can look
 * @param {() => number} [o.now]
 */
export function createRadioMonitor({ myNum = () => null, maxRows = 250, recentMs = 15 * 60e3, now = Date.now } = {}) {
  const rows = []; // oldest first, at most maxRows
  const received = []; // { ts, snr, rssi, bad } per frame received, oldest first, for recent()
  const byKey = new Map(); // "id:from" -> the latest row for that packet
  const byId = new Map(); // packet id -> { portnum, chIndex, undecodable }: what any line said about it
  const links = new Map(); // last-hop byte -> { byte, nums, count, lastTs, lastSnr, lastRssi, bestSnr }
  const totals = { heard: 0, damaged: 0, repeats: 0, sent: 0, relayed: 0 };
  const radio = { freq: null, txPower: null, region: null, preset: null, slot: null, util: null, noise: null };
  let seq = 0;
  let lastHeard = null;

  const keyOf = (e) => `${e.id}:${e.from}`;

  function push(row) {
    row.seq = ++seq;
    row.ts = now();
    rows.push(row);
    while (rows.length > maxRows) {
      const old = rows.shift();
      if (byKey.get(keyOf(old)) === old) byKey.delete(keyOf(old));
    }
    if (row.id != null && row.status !== "bad") byKey.set(keyOf(row), row);
    return row;
  }

  // Kept apart from rows, so the counts don't depend on how many rows the list keeps.
  function noteReceived(row) {
    received.push({ ts: row.ts, snr: row.snr, rssi: row.rssi, bad: row.status === "bad" });
    const since = row.ts - recentMs;
    let old = 0;
    while (old < received.length && received[old].ts < since) old++;
    if (old) received.splice(0, old);
  }

  function noteId(id, fact) {
    byId.set(id, { ...byId.get(id), ...fact });
    if (byId.size > 1000) byId.delete(byId.keys().next().value);
  }

  function noteLink(row) {
    const hop = lastHop(row);
    if (!hop) return;
    const l = links.get(hop.byte) ?? { byte: hop.byte, nums: new Set(), count: 0, bestSnr: -Infinity };
    if (hop.num != null) l.nums.add(hop.num);
    l.count++;
    l.lastTs = row.ts;
    l.lastSnr = row.snr;
    l.lastRssi = row.rssi;
    if (row.snr != null) l.bestSnr = Math.max(l.bestSnr, row.snr);
    links.set(hop.byte, l);
  }

  function apply(e) {
    const t = now();
    switch (e.kind) {
      case "rx": {
        const row = push({ ...e, dir: "rx", status: "ok" });
        totals.heard++;
        lastHeard = row;
        noteLink(row);
        noteReceived(row);
        return true;
      }
      case "bad":
        totals.damaged++;
        noteReceived(push({ dir: "rx", status: "bad", snr: e.snr, rssi: e.rssi, error: e.error, len: e.len }));
        return true;
      case "tx": {
        const mine = e.from === myNum() || myNum() == null;
        totals[mine ? "sent" : "relayed"]++;
        push({ ...e, dir: "tx", status: mine ? "sent" : "relayed", snr: undefined, rssi: undefined });
        return true;
      }
      case "dupe":
      case "decoded":
      case "undecodable": {
        if (e.kind === "decoded") noteId(e.id, { portnum: e.portnum, chIndex: e.ch });
        if (e.kind === "undecodable") noteId(e.id, { undecodable: true });
        const row = byKey.get(keyOf(e));
        if (!row || row.dir !== "rx") return e.kind === "decoded";
        if (e.kind === "dupe" && row.status === "ok") {
          row.status = "repeat";
          totals.repeats++;
        } else if (e.kind === "decoded") {
          row.decoded = true;
          row.portnum = e.portnum;
          row.chIndex = e.ch; // after decoding, Ch is our channel index rather than the hash
          row.pki = e.pki;
          row.requestId = e.requestId;
        } else if (e.kind === "undecodable") row.undecodable = true;
        return true;
      }
      case "other":
        noteId(e.id, { portnum: e.portnum });
        return false;
      case "util":
        radio.util = { channel: e.channelUtil, tx: e.airUtilTx, ts: t };
        return true;
      case "noise":
        radio.noise = { average: e.average, latest: e.latest, samples: e.samples, ts: t };
        return true;
      case "freq":
        radio.freq = e.mhz;
        return true;
      case "power":
        radio.txPower = e.dbm;
        return true;
      case "radio":
        Object.assign(radio, { region: e.region, preset: e.preset, slot: e.slot });
        return true;
    }
    return false;
  }

  return {
    /** Reads one log line; true if anything shown changed. */
    ingest(line) {
      const e = parseLogLine(line);
      return e ? apply(e) : false;
    },
    rows,
    totals,
    radio,
    links,
    get lastHeard() {
      return lastHeard;
    },
    /**
     * What the node learned about a row's packet from any copy of it: { portnum, chIndex, undecodable }.
     * Repeats aren't decoded again, and the log shows our own sends only once they're encrypted.
     */
    about(row) {
      const known = row.id != null ? byId.get(row.id) : undefined;
      return {
        portnum: row.portnum ?? known?.portnum,
        chIndex: row.chIndex ?? known?.chIndex,
        undecodable: Boolean(row.undecodable || known?.undecodable),
      };
    },
    /** Frames received in the last `ms` (at most recentMs): counts and median signal. Clear() keeps these. */
    recent(ms = recentMs) {
      const since = now() - Math.min(ms, recentMs);
      const heard = [];
      let damaged = 0;
      for (let i = received.length - 1; i >= 0 && received[i].ts >= since; i--) {
        const r = received[i];
        if (r.bad) damaged++;
        else heard.push(r);
      }
      return {
        heard: heard.length,
        damaged,
        snr: median(heard.map((r) => r.snr)),
        rssi: median(heard.map((r) => r.rssi)),
      };
    },
    /** Empties the list; the session totals and recent() stay. */
    clear() {
      rows.length = 0;
      byKey.clear();
    },
  };
}

function median(values) {
  const v = values.filter((x) => x != null).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}
