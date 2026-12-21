// Owns the Meshtastic node running in this tab: the wasm firmware, the MeshStick
// over WebUSB, the firmware's cooperative loop, and persistence to IndexedDB.
// app.js only talks to it through startNode()'s return value.
//
// Two rules this file enforces (the reasons are in transport-wasm.js):
// - Anything that enters wasm (wasm_set_region, the API calls) runs only BETWEEN
//   wasm_loop_once() ticks, never while a tick is suspended on a USB transfer.
// - The firmware's reboot() arrives as Module.onReboot, from inside a tick. We let
//   that tick finish, flush the filesystem to IndexedDB, and only then let the page
//   reload. The firmware's own saves don't flush, so without this a setting saved
//   just before a reboot (a new name, for one) could be lost.
import createMeshNode from "./dist/meshnode.mjs";
import { CH341 } from "../src/ch341.js";
import { createCH341Bridge } from "../wasm/bridge.js";
import { mountPersistentFS } from "./fs-setup.js";
import { createWasmTransport } from "./transport-wasm.js";
import { applyAdapter } from "./adapters.js";
import { readTree, replaceTree } from "./node-files.js";

const MIN_TICK_MS = 5;
const MAX_TICK_MS = 50;
const FLUSH_EVERY_MS = 5000;
// The firmware writes the people it has heard (nodes.proto) only now and then, and a tab
// never gets the clean shutdown that would save the rest, so the runtime asks it to.
const SAVE_NODES_EVERY_MS = 30000;

export const webUsbSupported = () => typeof navigator !== "undefined" && "usb" in navigator;

/** The stick, if this site was already allowed to use it. Never prompts. */
export async function findGrantedStick() {
  const c = await CH341.tryReconnect();
  return c ? c.device : null;
}

/** Shows Chrome's device picker. Must be called from a click handler. */
export async function requestStick() {
  return (await CH341.request()).device;
}

/**
 * Boots the firmware against `usbDevice` and starts its loop.
 * @param {object} o
 * @param {USBDevice} o.usbDevice
 * @param {object|null} o.adapter   a preset from adapters.js (null = firmware default)
 * @param {(line: string, isErr: boolean) => void} o.onLog   firmware stdout/stderr
 * @param {() => void} o.onReboot   firmware asked to restart; state is already flushed
 * @param {(e: unknown) => void} o.onFatal   the loop died
 * @param {Record<string, Uint8Array>} [o.restoreFiles]   a backup's firmware files: they
 *   replace this browser's saved node before the firmware starts
 */
export async function startNode({ usbDevice, adapter, onLog, onReboot, onFatal, restoreFiles }) {
  const clock = createClock();
  const Module = await createMeshNode({
    print: (t) => onLog(t, false),
    printErr: (t) => onLog(t, true),
    noInitialRun: true,
    // Every sleep inside the firmware (wasm_sleep in portduino_glue_wasm.cpp).
    sleep: clock.sleep,
  });

  let rebootRequested = false;
  Module.onReboot = () => {
    rebootRequested = true; // acted on after the current tick returns
  };
  Module.ch341 = createCH341Bridge(Module, usbDevice);
  await mountPersistentFS(Module);
  if (restoreFiles) {
    // Restore while the firmware isn't running yet, so nothing it writes can race us.
    replaceTree(Module.FS, restoreFiles);
    await new Promise((resolve, reject) => Module.FS.syncfs(false, (err) => (err ? reject(err) : resolve())));
  }
  applyAdapter(Module, adapter);
  await Module.ccall("wasm_setup", null, [], [], { async: true });

  const transport = createWasmTransport(Module);
  const actions = [];
  let running = true;

  // Flush the in-memory filesystem to IndexedDB and resolve when it's written.
  // Shares the __fsSyncing flags with the firmware's own wasm_fs_sync() so the two
  // never run a sync at the same time.
  function flush() {
    return new Promise((resolve) => {
      const attempt = () => {
        if (Module.__fsSyncing) return void setTimeout(attempt, 50);
        Module.__fsSyncing = true;
        Module.__fsSyncPending = false;
        Module.FS.syncfs(false, (err) => {
          Module.__fsSyncing = false;
          if (err) console.warn("syncfs:", err);
          if (Module.__fsSyncPending) attempt(); // something changed mid-sync
          else resolve();
        });
      };
      attempt();
    });
  }

  let nextTick = null;
  const flushTimer = setInterval(flush, FLUSH_EVERY_MS);
  const saveNodesTimer = setInterval(() => saveNodes().catch(() => {}), SAVE_NODES_EVERY_MS);

  function halt() {
    running = false;
    nextTick?.cancel();
    clock.stop();
    clearInterval(flushTimer);
    clearInterval(saveNodesTimer);
    for (const a of actions.splice(0)) a.reject(new Error("node stopped"));
  }

  async function tick() {
    if (!running) return;
    let delay;
    try {
      delay = await Module.ccall("wasm_loop_once", "number", [], [], { async: true });
      // Between ticks: run queued actions one at a time, then move API traffic in
      // both directions. An action that returns a promise (an async ccall that talks
      // to the radio) is awaited before anything else enters wasm: Asyncify allows
      // only one suspended operation at a time.
      for (const a of actions.splice(0)) {
        try {
          a.resolve(await a.fn());
        } catch (e) {
          a.reject(e);
        }
      }
      await transport.pumpBetweenTicks();
    } catch (e) {
      halt();
      onFatal(e);
      return;
    }
    if (rebootRequested) {
      halt();
      await flush();
      onReboot();
      return;
    }
    nextTick = clock.after(Math.min(Math.max(delay || MIN_TICK_MS, MIN_TICK_MS), MAX_TICK_MS), tick);
  }

  /** Runs `fn` between ticks and resolves with its result. */
  function between(fn) {
    if (!running) return Promise.reject(new Error("node stopped"));
    return new Promise((resolve, reject) => actions.push({ fn, resolve, reject }));
  }

  /** Has the firmware write its node list to the FS, then flushes it to IndexedDB. */
  async function saveNodes() {
    const rc = await between(() => Module.ccall("wasm_save_nodedb", "number", [], [], { async: true }));
    if (rc !== 0) throw new Error(`saving the node list failed (${rc})`);
    await flush();
  }

  nextTick = clock.after(0, tick);

  return {
    transport,
    flush,
    /**
     * Retunes the radio to a RegionCode; resolves 0 on success, -1 if the firmware
     * rejects it. Must be an async ccall: retuning does SPI over WebUSB, and in this
     * Asyncify build a plain ccall that suspends hits an assertion that aborts the
     * whole module.
     */
    setRegion: (code) =>
      between(() => Module.ccall("wasm_set_region", "number", ["number"], [code], { async: true })),
    /** Sets the LoRa modem preset live, like setRegion (and async for the same reason); resolves 0 on success. */
    setModemPreset: (preset) =>
      between(() => Module.ccall("wasm_set_modem_preset", "number", ["number"], [preset], { async: true })),
    saveNodes,
    /** The firmware's files as they are now ({ "prefs/config.proto": bytes, ... }), read between ticks. */
    readFiles: () => between(() => readTree(Module.FS)),
    /** Stops the loop, saves state and releases the stick. */
    async stop() {
      try {
        await saveNodes();
      } catch {
        /* stopping anyway: the last periodic save stands */
      }
      halt();
      await flush();
      try {
        await usbDevice.close();
      } catch {
        /* already closed or unplugged */
      }
    },
    /**
     * Factory reset: stops the loop, deletes every file the firmware keeps (identity
     * and keys, oem/mac, config, channels, node list) and saves that to IndexedDB, then
     * releases the stick. The next start boots a brand-new node: a new MAC now, new keys
     * when its region is set. Rejects if the files couldn't be deleted from storage.
     */
    async erase() {
      halt();
      await flush(); // lets a sync that's already running finish first
      replaceTree(Module.FS, {});
      await new Promise((resolve, reject) => {
        Module.__fsSyncing = true;
        Module.FS.syncfs(false, (err) => {
          Module.__fsSyncing = false;
          err ? reject(err) : resolve();
        });
      });
      try {
        await usbDevice.close();
      } catch {
        /* already closed or unplugged */
      }
    },
    /** Stops the loop without touching the (already gone) stick. */
    halt,
  };
}

// The node's clock: the gap between loop ticks and every sleep inside the firmware.
// Chrome throttles timers on a hidden tab's main thread, to about once a second and,
// after five minutes, to about once a minute. The firmware sleeps many times per tick
// (RadioLib yields while it waits on the radio), so on page timers a background tab
// stopped hearing the mesh for minutes at a time. A dedicated worker's timers aren't
// throttled that way, so this one does the timing and the page only gets messages.
// Falls back to page timers if a worker can't be created.
function createClock() {
  let worker = null;
  try {
    const src = "const t=new Map();onmessage=({data:[id,ms]})=>{if(ms<0){clearTimeout(t.get(id));t.delete(id);return}t.set(id,setTimeout(()=>{t.delete(id);postMessage(id)},ms))}";
    worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
  } catch {
    /* page timers below */
  }
  const waiting = new Map();
  let nextId = 1;
  if (worker) {
    worker.onmessage = ({ data: id }) => {
      const fn = waiting.get(id);
      waiting.delete(id);
      fn?.();
    };
  }
  /** Calls `fn` after `ms`; returns { cancel }. */
  function after(ms, fn) {
    if (!worker) {
      const t = setTimeout(fn, ms);
      return { cancel: () => clearTimeout(t) };
    }
    const id = nextId++;
    waiting.set(id, fn);
    worker.postMessage([id, ms]);
    return {
      cancel: () => {
        if (waiting.delete(id)) worker.postMessage([id, -1]);
      },
    };
  }
  return {
    after,
    sleep: (ms) => new Promise((resolve) => after(Math.max(0, ms | 0), resolve)),
    /** Ends the worker. A firmware sleep still pending finishes on a page timer, so a
     *  tick that was mid-sleep completes rather than staying suspended forever. */
    stop: () => {
      if (!worker) return;
      worker.terminate();
      worker = null;
      for (const fn of waiting.values()) setTimeout(fn, 0);
      waiting.clear();
    },
  };
}
