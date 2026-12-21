// Reading a traceroute reply (a RouteDiscovery from TRACEROUTE_APP).
//
// The request collects, in `route`, each relay that passed it on, and in `snrTowards` the SNR
// each radio heard it at: one entry per relay, then the target's. The reply does the same on
// the way back in `routeBack` and `snrBack`, the last entry being our own radio's. SNRs are in
// quarter-dB. A relay the firmware knows was there but couldn't name (one running firmware
// that doesn't add itself) is 0xffffffff, with an SNR of -128.

export const TRACE_WAIT_MS = 30000;
export const UNKNOWN_HOP = 0xffffffff;
const UNKNOWN_SNR = -128; // INT8_MIN

const snrAt = (snrs, i) => (i < snrs.length && snrs[i] !== UNKNOWN_SNR ? snrs[i] / 4 : null);

/** One way through the mesh: [{ num, snr }], first radio to last; snr is how well that radio heard the one before it (dB, or null). */
function path(from, relays, snrs, to) {
  return [
    { num: from >>> 0, snr: null },
    ...relays.map((num, i) => ({ num: num >>> 0, snr: snrAt(snrs, i) })),
    { num: to >>> 0, snr: snrAt(snrs, relays.length) },
  ];
}

/**
 * Both ways of a traceroute from us to `target`.
 * @param {{ route?: number[], snrTowards?: number[], routeBack?: number[], snrBack?: number[] }} discovery
 * @returns {{ towards: {num: number, snr: number|null}[], back: {num: number, snr: number|null}[] | null }}
 *   back is null when the reply carried no return path (a target on older firmware)
 */
export function traceHops(discovery, myNum, target) {
  const route = discovery?.route ?? [];
  const routeBack = discovery?.routeBack ?? [];
  const snrBack = discovery?.snrBack ?? [];
  return {
    towards: path(myNum, route, discovery?.snrTowards ?? [], target),
    back: routeBack.length || snrBack.length ? path(target, routeBack, snrBack, myNum) : null,
  };
}
