# Firmware patches

The web client runs the Meshtastic firmware compiled to WebAssembly. It needs three
patches on top of the pinned firmware. Apply them in this order:

| File | What it is |
| --- | --- |
| `firmware-pki-identity.patch` | Backport of meshtastic/firmware PR #11426 (commit `389559b`), plus a hand-resolved conflict in `AdminModule.cpp`. It keeps the node number tied to the PKI public key (`my_node_num == crc32(public_key)`). Without it, other radios drop this node's NodeInfo and can't DM it ("no key"). |
| `firmware-browser-node.patch` | Browser-node changes, not meant for upstream as they stand. Adds `wasm_save_nodedb()`, which the app calls every 30 s and before stopping because a tab never gets a clean shutdown. Adds `wasm_set_modem_preset()`, so new nodes start on Medium Fast. Keeps nodes without a NodeInfo across restarts. Trusts the browser clock (NTP quality), so last-heard times are recorded. Raises the node cap from 80 to 250. |
| `firmware-host-sleep.patch` | Every sleep in the node (`delay()`, `yield()`, the main loop's idle wait) goes through `wasm_sleep`, which awaits `Module.sleep(ms)` when the page provides it. The app times those sleeps from a worker. Chrome throttles a hidden tab's own timers to once a minute, and on them a background tab stopped hearing the mesh for minutes at a time. |

## Rebuilding the wasm node

The build expects a firmware checkout inside this repo in `firmware/` (git ignores it), or
next to it in `../firmware`, or set `FW=`; and Emscripten 6.0.1.

```sh
# firmware, pinned to the commit the patches were made against
git init firmware
git -C firmware fetch --depth 1 https://github.com/meshtastic/firmware.git e14849a2b8e899a82bdfe4374418593d34cf8844
git -C firmware checkout -b wasm-pki-identity-fix FETCH_HEAD
git -C firmware submodule update --init --recursive
git -C firmware am "$PWD/patches/firmware-pki-identity.patch" "$PWD/patches/firmware-browser-node.patch" \
  "$PWD/patches/firmware-host-sleep.patch"

# Emscripten 6.0.1, installed into ./emsdk (build_node.sh finds it there)
EMSDK_VERSION=6.0.1 ./tools/setup-emsdk.sh

./wasm/build_node.sh                 # firmware -> web/dist/meshnode.{mjs,wasm}
npx -y pnpm@11.9.0 run build:site    # -> _site/ (the app is _site/index.html)
npx -y pnpm@11.9.0 test
node tools/serve.mjs 8080            # http://localhost:8080/_site/
```

Once PR #11426 is in a firmware release, drop that patch and move the pin forward,
rebasing the other patches onto it.
