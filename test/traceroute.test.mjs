import { test } from "node:test";
import assert from "node:assert/strict";
import { traceHops, UNKNOWN_HOP } from "../web/traceroute.js";

// Made-up node numbers.
const ME = 0x12345678;
const TARGET = 0x0badcafe;
const A = 0x7e57a0e7;
const B = 0x7e57b0ba;

test("a direct trace is one hop each way", () => {
  assert.deepEqual(traceHops({ route: [], snrTowards: [26], routeBack: [], snrBack: [-10] }, ME, TARGET), {
    towards: [
      { num: ME, snr: null },
      { num: TARGET, snr: 6.5 },
    ],
    back: [
      { num: TARGET, snr: null },
      { num: ME, snr: -2.5 },
    ],
  });
});

test("relays are listed in order, each with the SNR it heard the last radio at", () => {
  const r = traceHops({ route: [A, B], snrTowards: [40, -12, 8], routeBack: [B], snrBack: [4, -44] }, ME, TARGET);
  assert.deepEqual(r.towards, [
    { num: ME, snr: null },
    { num: A, snr: 10 },
    { num: B, snr: -3 },
    { num: TARGET, snr: 2 },
  ]);
  assert.deepEqual(r.back, [
    { num: TARGET, snr: null },
    { num: B, snr: 1 },
    { num: ME, snr: -11 },
  ]);
});

test("unknown relays and missing SNRs come through as such", () => {
  const r = traceHops({ route: [UNKNOWN_HOP, A], snrTowards: [-128], routeBack: [], snrBack: [] }, ME, TARGET);
  assert.deepEqual(r.towards, [
    { num: ME, snr: null },
    { num: UNKNOWN_HOP, snr: null },
    { num: A, snr: null },
    { num: TARGET, snr: null },
  ]);
  assert.equal(r.back, null); // no return path reported
  assert.deepEqual(traceHops(undefined, ME, TARGET).towards, [
    { num: ME, snr: null },
    { num: TARGET, snr: null },
  ]);
});
