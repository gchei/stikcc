import test from "node:test";
import assert from "node:assert/strict";
import { createRadioMonitor, parseLogLine, portLabel, presetParams, signalQuality, snrLimit } from "../web/radio-monitor.js";

// Real firmware log formats; the node and packet IDs are made up.
const ME = 0x12345678;
const L = {
  rx: "DEBUG | 03:07:01 30.517 [RadioIf] Lora RX (id=0x00d4e5f6 fr=0x7e57d0b4 to=0xffffffff, transport = 0, WantAck=0, HopLim=2 Ch=0x80 encrypted len=59 rxSNR=-2.5 rxRSSI=-108 hopStart=7 relay=0xb4)",
  undecodable:
    "DEBUG | 03:07:01 30.543 [Router] packet decoding failed or skipped (no PSK?) (id=0x00d4e5f6 fr=0x7e57d0b4 to=0xffffffff, transport = 1, WantAck=0, HopLim=2 Ch=0x80 encrypted len=59 rxtime=1797390421 rxSNR=-2.5 rxRSSI=-108 hopStart=7 relay=0xb4)",
  relayTx:
    "DEBUG | 03:07:02 31.375 [RadioIf] Started Tx (id=0x00d4e5f6 fr=0x7e57d0b4 to=0xffffffff, transport = 1, WantAck=0, HopLim=1 Ch=0x80 encrypted len=59 rxtime=1797390421 rxSNR=-2.5 rxRSSI=-108 hopStart=7 relay=0x78 priority=64)",
  rxAgain:
    "DEBUG | 03:07:04 33.590 [RadioIf] Lora RX (id=0x00d4e5f6 fr=0x7e57d0b4 to=0xffffffff, transport = 0, WantAck=0, HopLim=1 Ch=0x80 encrypted len=59 rxSNR=11 rxRSSI=-44 hopStart=7 relay=0xbf)",
  dupe: "DEBUG | 03:07:04 33.616 [Router] Ignore dupe incoming msg (id=0x00d4e5f6 fr=0x7e57d0b4 to=0xffffffff, transport = 1, WantAck=0, HopLim=1 Ch=0x80 encrypted len=59 rxSNR=11 rxRSSI=-44 hopStart=7 relay=0xbf)",
  direct:
    "DEBUG | 04:50:25 469.520 [RadioIf] Lora RX (id=0x00a1b2c3 fr=0x7e57a0e7 to=0xffffffff, transport = 0, WantAck=0, HopLim=3 Ch=0x1f encrypted len=82 rxSNR=10.75 rxRSSI=-21 hopStart=3 relay=0xe7)",
  decoded:
    "DEBUG | 04:50:25 469.548 [Router] decoded message (id=0x00a1b2c3 fr=0x7e57a0e7 to=0xffffffff, transport = 1, WantAck=0, HopLim=3 Ch=0x0 Portnum=4 rxtime=1797396625 rxSNR=10.75 rxRSSI=-21 hopStart=3 relay=0xe7)",
  bad: "ERROR | 00:43:25 35.654 [RadioIf] Ignore received packet due to error=-7 (maybe id=0x0000abcd fr=0x7e57b0ba to=0x7e57c0a6 flags=0x61 rxSNR=-12.75 rxRSSI=-119 nextHop=0x60 relay=0xc)",
  ownTx:
    "DEBUG | 05:00:02 12.001 [RadioIf] Started Tx (id=0x0badcafe fr=0x12345678 to=0xffffffff, transport = 0, WantAck=0, HopLim=3 Ch=0x1f encrypted len=165 rxtime=1797445202 relay=0x78 priority=64)",
  ownFromPhone:
    "DEBUG | 05:00:01 11.900 [Router] Forwarding to phone (id=0x0badcafe fr=0x12345678 to=0xffffffff, transport = 0, WantAck=0, HopLim=3 Ch=0x0 Portnum=1 rxtime=1797445201 priority=64)",
  util: "INFO  | 00:44:25 95.001 [DeviceTelemetry] Send: air_util_tx=0.012111, channel_utilization=0.850000, battery_level=101, voltage=0.000000, uptime=60",
  noise: "DEBUG | 00:44:25 95.002 [DeviceTelemetry] Noise floor: -112 dBm (samples: 3, latest: -110 dBm)",
  freq: "INFO  | 00:42:30 0.512 [RadioIf] Radio freq=913.125, config.lora.frequency_offset=0.000",
  setRadio: "INFO  | 00:42:30 0.513 [RadioIf] Set radio: region=US, name=MediumFast, config=4, ch=44, power=30",
  power: "INFO  | 00:42:30 0.600 [RadioIf] Final Tx power: 22 dBm",
};

test("parseLogLine reads a received frame", () => {
  const e = parseLogLine(L.rx);
  assert.equal(e.kind, "rx");
  assert.equal(e.id, 0x00d4e5f6);
  assert.equal(e.from, 0x7e57d0b4);
  assert.equal(e.to, 0xffffffff);
  assert.equal(e.ch, 0x80);
  assert.equal(e.hopLimit, 2);
  assert.equal(e.hopStart, 7);
  assert.equal(e.relay, 0xb4);
  assert.equal(e.len, 59);
  assert.equal(e.snr, -2.5);
  assert.equal(e.rssi, -108);
  assert.equal(e.encrypted, true);
});

test("parseLogLine reads damaged frames, decodes, our port names and radio settings", () => {
  const bad = parseLogLine(L.bad);
  assert.equal(bad.kind, "bad");
  assert.equal(bad.error, -7);
  assert.equal(bad.snr, -12.75);
  assert.equal(bad.rssi, -119);
  const dec = parseLogLine(L.decoded);
  assert.equal(dec.kind, "decoded");
  assert.equal(dec.portnum, 4);
  assert.equal(dec.ch, 0);
  assert.equal(dec.encrypted, false);
  assert.equal(parseLogLine(L.ownFromPhone).kind, "other");
  assert.equal(parseLogLine(L.undecodable).kind, "undecodable");
  assert.equal(parseLogLine(L.dupe).kind, "dupe");
  assert.equal(parseLogLine(L.relayTx).kind, "tx");
  assert.deepEqual(parseLogLine(L.util), { kind: "util", airUtilTx: 0.012111, channelUtil: 0.85 });
  assert.deepEqual(parseLogLine(L.noise), { kind: "noise", average: -112, samples: 3, latest: -110 });
  assert.deepEqual(parseLogLine(L.freq), { kind: "freq", mhz: 913.125 });
  assert.deepEqual(parseLogLine(L.power), { kind: "power", dbm: 22 });
  assert.deepEqual(parseLogLine(L.setRadio), { kind: "radio", region: "US", presetName: "MediumFast", preset: 4, slot: 45 });
});

test("parseLogLine ignores everything else, including the default noise floor in local stats", () => {
  for (const line of [
    "DEBUG | 00:43:26 36.700 [RadioIf] caught missed RX_DONE",
    "INFO  | 00:44:25 95.003 [DeviceTelemetry] Sending local stats: uptime=60, channel_utilization=0.850000, air_util_tx=0.012111, num_online_nodes=2, num_total_nodes=2, noise_floor=-120",
    "DEBUG | 00:44:26 96.000 [Router] No rebroadcast: Role = CLIENT_MUTE or Rebroadcast Mode = NONE",
    "DEBUG | 05:00:02 12.000 [Router] enqueue for send (id=0x0badcafe fr=0x12345678 to=0xffffffff, transport = 0, WantAck=0, HopLim=3 Ch=0x1f encrypted len=165)",
    "",
  ])
    assert.equal(parseLogLine(line), null, line);
});

test("the monitor follows a packet: heard, not ours to read, relayed by us, heard again", () => {
  let t = 1000;
  const m = createRadioMonitor({ myNum: () => ME, now: () => t });
  for (const line of [L.rx, L.undecodable, L.relayTx, L.rxAgain, L.dupe]) {
    assert.equal(m.ingest(line), true, line);
    t += 1000;
  }
  assert.equal(m.rows.length, 3);
  const [first, tx, again] = m.rows;
  assert.equal(first.status, "ok");
  assert.equal(first.undecodable, true);
  assert.equal(tx.dir, "tx");
  assert.equal(tx.status, "relayed");
  assert.equal(tx.snr, undefined); // a relay's line repeats the reception's signal; it isn't ours
  assert.equal(again.status, "repeat");
  assert.equal(m.about(again).undecodable, true); // the repeat wasn't tried again, but its first copy was
  assert.equal(m.about(tx).undecodable, true);
  assert.deepEqual(m.totals, { heard: 2, damaged: 0, repeats: 1, sent: 0, relayed: 1 });
  assert.equal(m.lastHeard, again);
});

test("the monitor names decoded packets, our own sends and damaged frames", () => {
  const m = createRadioMonitor({ myNum: () => ME });
  m.ingest(L.direct);
  m.ingest(L.decoded);
  m.ingest(L.ownFromPhone);
  m.ingest(L.ownTx);
  m.ingest(L.bad);
  m.ingest(L.direct.replace("rxSNR=10.75", "rxSNR=3")); // heard again through someone else
  m.ingest(L.dupe.replace(/id=0x00d4e5f6 fr=0x7e57d0b4/, "id=0x00a1b2c3 fr=0x7e57a0e7"));
  const [direct, own, bad, repeat] = m.rows;
  assert.equal(repeat.status, "repeat");
  assert.deepEqual(m.about(repeat), { portnum: 4, chIndex: 0, undecodable: false });
  assert.equal(direct.decoded, true);
  assert.equal(m.about(direct).portnum, 4);
  assert.equal(direct.chIndex, 0);
  assert.equal(m.about(direct).undecodable, false);
  assert.equal(own.status, "sent");
  assert.equal(m.about(own).portnum, 1); // known from the line that handed it to the phone
  assert.equal(bad.status, "bad");
  assert.equal(bad.id, undefined); // a damaged frame's header can't be trusted
  assert.deepEqual(m.totals, { heard: 2, damaged: 1, repeats: 1, sent: 1, relayed: 0 });
});

test("the monitor tracks who it hears directly: the sender when hops are 0, else the relay byte", () => {
  let t = 0;
  const m = createRadioMonitor({ myNum: () => ME, now: () => (t += 1000) });
  m.ingest(L.direct);
  m.ingest(L.rx);
  m.ingest(L.rxAgain);
  const direct = m.links.get(0xe7);
  assert.equal(direct.count, 1);
  assert.deepEqual([...direct.nums], [0x7e57a0e7]);
  assert.equal(direct.lastSnr, 10.75);
  const relay = m.links.get(0xb4);
  assert.equal(relay.count, 1);
  assert.equal(relay.nums.size, 0); // relayed: only the last byte is known
  assert.equal(m.links.get(0xbf).bestSnr, 11);
});

test("the monitor keeps radio settings and summarizes recent signal", () => {
  let t = 0;
  const m = createRadioMonitor({ now: () => t });
  for (const line of [L.freq, L.setRadio, L.power, L.util, L.noise]) m.ingest(line);
  assert.equal(m.radio.freq, 913.125);
  assert.equal(m.radio.preset, 4);
  assert.equal(m.radio.slot, 45);
  assert.equal(m.radio.region, "US");
  assert.equal(m.radio.txPower, 22);
  assert.equal(m.radio.util.channel, 0.85);
  assert.equal(m.radio.noise.average, -112);
  m.ingest(L.rx); // SNR -2.5, RSSI -108
  t = 10 * 60e3;
  m.ingest(L.direct); // SNR 10.75, RSSI -21
  m.ingest(L.bad);
  assert.deepEqual(m.recent(15 * 60e3), { heard: 2, damaged: 1, snr: 4.125, rssi: -64.5 });
  assert.deepEqual(m.recent(60e3), { heard: 1, damaged: 1, snr: 10.75, rssi: -21 });
});

test("the monitor caps its list and clear() empties it but keeps totals", () => {
  let t = 0;
  const m = createRadioMonitor({ maxRows: 2, now: () => t });
  m.ingest(L.rx);
  m.ingest(L.direct);
  m.ingest(L.bad);
  assert.equal(m.rows.length, 2);
  m.ingest(L.dupe); // its frame was dropped from the list: nothing to mark
  assert.equal(m.totals.repeats, 0);
  m.clear();
  assert.equal(m.rows.length, 0);
  assert.equal(m.totals.heard, 2);
  // The 15-minute counts don't come from the list, so neither the cap nor clear() changes them.
  assert.deepEqual(m.recent(), { heard: 2, damaged: 1, snr: 4.125, rssi: -64.5 });
  t = 15 * 60e3 + 1;
  assert.deepEqual(m.recent(), { heard: 0, damaged: 0, snr: null, rssi: null });
});

test("the list keeps the last 250 frames by default", () => {
  const m = createRadioMonitor();
  for (let i = 0; i < 300; i++) m.ingest(L.bad);
  assert.equal(m.rows.length, 250);
  assert.equal(m.totals.damaged, 300);
  assert.equal(m.recent().damaged, 300);
});

test("signal quality is the SNR margin over what the preset can decode", () => {
  assert.deepEqual(presetParams(4), { sf: 9, bw: 250, cr: 5 });
  assert.equal(snrLimit(4), -12.5);
  assert.equal(snrLimit(0), -17.5);
  assert.equal(snrLimit(99), null);
  assert.equal(signalQuality(-2, 4).label, "Strong");
  assert.equal(signalQuality(-6, 4).label, "Good");
  assert.equal(signalQuality(-8.75, 4).label, "Weak");
  assert.equal(signalQuality(-13.75, 4).label, "Very weak");
  assert.equal(signalQuality(null, 4), null);
  assert.equal(portLabel(67), "Telemetry");
  assert.equal(portLabel(999), "Port 999");
});
