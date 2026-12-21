# stik.cc

stik.cc is a web app you can use with a LoRa USB radio stick like the Elecrow MeshStick.
You can plug in your radio stick, go to stik.cc (or download the Chrome stik.cc browser app to
your computer), and easily message your neighbors.

There is no app to install, no account, and none of your messages or data ever travels
over the internet.  Your browser functions like the flash memory on your mesh radio.
This was made possible by the meshtasticd-wasm-node project.

stik.cc was developed to help members of the MSPMesh group, but can be used by anyone.

stik.cc runs the open-source [Meshtastic®](https://meshtastic.org) firmware, compiled to
WebAssembly, inside the page. The page drives the radio over WebUSB, so a USB stick plugged
into a computer becomes a full mesh node. Because it runs the same firmware as other Meshtastic
radios, it joins the mesh they form.

**Live at <https://stik.cc>.** Plug in the stick, open the page in Chrome or Edge, click
**Connect USB stick**, and pick the stick.

## What it does

- **Messages:** channels and direct messages, with replies, reactions (including the 0️⃣–7️⃣
  hop counts people use for radio checks), delivery status and unread counts.
- **Nodes:** every node your radio knows about, with names and when each was last heard.
- **Radio:** who your radio hears directly and how well, a live list of every packet it hears
  or sends (including damaged ones and traffic between other nodes), and traceroute.
- **Settings:** name, region, modem preset, role, how often the node announces itself,
  channels and keys, backup and restore, factory reset.
- **Install as an app:** from the [install page](https://stik.cc/install.html), in Chrome or
  Edge. Once installed (or visited), it also works with no internet connection.
- **Private by design:** the node, its keys and your messages live in this browser
  (IndexedDB and localStorage). Your messages go out over the radio and nowhere else.

## Requirements

- **Browser:** Chrome, Edge, Brave, Vivaldi, Opera, or another Chromium-based browser on a
  computer. Safari, Firefox and iPhones have no WebUSB.
- **Computer:** Mac, Windows or Linux with a free USB port.
  - Linux: the stick must not be claimed by a kernel driver (its SPI mode, PID `0x5512`,
    usually isn't); you may need a udev rule to give your user access.
  - Windows: you'll likely need to install the WinUSB driver for the stick with Zadig.
- **Radio:** a LoRa USB stick built on the CH341 USB-to-SPI bridge with an SX1262 or SX1268
  radio. Tested with the Elecrow MeshStick; Settings lists the other sticks the firmware knows
  (MeshToad, Pinedio USB, uMesh and others).
- **Space:** about 4 MB.

Only one tab or window can use the stick at a time. You are responsible for using the radio
within the rules of your region; pick your region when you set up the node.

## How it works

- **The firmware in the page.** The desktop (portduino) build of the firmware, compiled with
  Emscripten. It keeps its usual `setup()` and `loop()`: the page calls `wasm_setup()` once
  and then pumps `wasm_loop_once()`.
- **Radio over WebUSB.** RadioLib talks SPI synchronously; WebUSB is promise-based. The
  firmware's WebUSB backend awaits the JavaScript CH341 driver (`src/ch341.js`) through
  Emscripten's Asyncify, one suspend per SPI transfer. RX and TX completion are found by
  polling the radio's IRQ flags each loop tick: no threads, no interrupts.
- **The app talks to the node like a phone would.** The firmware's `PhoneAPI` is exposed as
  wasm exports, and the official `@meshtastic/core` SDK drives it over an in-page transport.
- **Storage.** The firmware's files (identity, keys, config, node list) live in IndexedDB
  through Emscripten's IDBFS; chat history is in localStorage. Settings can back both up to
  a file and restore them on another computer.
- **Background tabs keep listening.** Every sleep in the firmware is timed by a small worker,
  because Chrome slows a hidden tab's own timers to once a minute.
- **Offline.** A service worker keeps a copy of the app (network first), so the installed
  app starts without a connection.

The firmware needs three small patches on top of upstream; see
[patches/README.md](patches/README.md) for what each one does.

## Keys and node number

**The private key** (`src/mesh/CryptoEngine.cpp:34`):

- It's 32 bytes from the firmware's random generator. The generator is seeded with 64 bytes
  from Chrome's `crypto.getRandomValues()`, the same source browsers use for HTTPS encryption
  keys. The route is `HardwareRNG.cpp`, then the C++ `std::random_device`, then Emscripten's
  `random_get`, then `crypto.getRandomValues`, and I confirmed that last step in the built
  loader.
- If the radio is running, the firmware also mixes in noise read from the SX1262 radio chip.
- A few extras go in too: the firmware version text, a device ID if one exists, and a
  standard random number. None of these needs to be secret; the 64 browser bytes alone make
  the key unguessable.
- **When it's made:** once, after the region is set during setup. That rule comes from
  `NodeDB.cpp:3623`. Firmware waits until then on every device type.
- **After that:** it's saved in the browser's storage and reused on every start. It's only
  regenerated if it's missing or on Meshtastic's list of known-weak keys.
- **The app's part:** it never creates or sends a key. It only displays the key when you
  click Show in Settings.

**The MAC address:** this setup has no hardware MAC.

- The stick's USB chip doesn't have one. So on first run the browser build makes up a random
  one, also from `crypto.getRandomValues()` (`portduino_glue_wasm.cpp:115`), and saves it in
  the browser.
- Your node number (the `!xxxxxxxx` ID) is the last 4 bytes of that made-up MAC
  (`NodeDB.cpp:1765`). Regular Meshtastic radios pick their node numbers from their MAC the
  same way. On those radios too, the key comes from random numbers, not the MAC.

**What follows from this:**

- **New identity per browser:** a new browser or website address gets a new random MAC, node
  number and key, unless you restore a backup.
- **The stick holds no identity:** plugging it into another computer doesn't carry your
  identity over.
- **Backup files hold the private key,** which is why Settings warns you to keep them
  private.

## Building from source

You need Node 24 or newer, Python 3 with [PlatformIO](https://platformio.org), git, and
Emscripten 6.0.1. The build expects the firmware checked out next to this repository
(`../firmware`; set `FW=` to use another path).

```sh
# The firmware, at the commit the patches were made against, with the patches applied
git init ../firmware
git -C ../firmware fetch --depth 1 https://github.com/meshtastic/firmware.git e14849a2b8e899a82bdfe4374418593d34cf8844
git -C ../firmware checkout -b stikcc FETCH_HEAD
git -C ../firmware submodule update --init --recursive
git -C ../firmware am "$PWD/patches/firmware-pki-identity.patch" \
  "$PWD/patches/firmware-browser-node.patch" "$PWD/patches/firmware-host-sleep.patch"

# Emscripten 6.0.1, installed into ./emsdk (or put your own on PATH)
EMSDK_VERSION=6.0.1 ./tools/setup-emsdk.sh

npx -y pnpm@11.9.0 install
npx -y pnpm@11.9.0 run build:wasm   # firmware -> web/dist/meshnode.{mjs,wasm}
npx -y pnpm@11.9.0 run build:site   # -> _site/ (the app is _site/index.html)
npx -y pnpm@11.9.0 test
node tools/serve.mjs 8080           # http://localhost:8080/_site/
```

`tools/serve.mjs` answers this computer only and never serves hidden files such as `.git`.
WebUSB needs a secure context, which `http://localhost` is.

The [CI workflow](.github/workflows/ci.yml) does the same on every push: tests, then the
firmware and the site from this repository alone. It deploys nothing.

## Hosting your own copy

`_site/` is a static site: copy it to any HTTPS host. The node is single-threaded, so it needs
no COOP/COEP headers. The server does need to send the right types:

| Files | Content type |
| --- | --- |
| `.js`, `.mjs` | `text/javascript` (browsers refuse modules otherwise) |
| `.wasm` | `application/wasm` |
| `.webmanifest` | `application/manifest+json` |

On Apache, an `.htaccess` with `AddType` lines does it. Apache also reserves `/icons/` for its
own images, which is why the app's icons are in `img/`.

## Developer tools

The upstream project's development pages and tools are still here:

| Path | What it is |
| --- | --- |
| `_site/debug.html` (`web/index.html`) | The full node with adapter and region pickers and an API check |
| `_site/meshnode-api.html` | The full node with a minimal `@meshtastic/core` UI |
| `_site/probe.html` | A hardware probe: checks the radio over WebUSB without the firmware |
| `tools/run-node.mjs` | Runs the same wasm node headless under Node, over `node-usb` |
| `tools/tcp-bridge.mjs` | Serves the node's API on TCP port 4403 for the Python CLI (`MESH_TCP=4403 node tools/run-node.mjs`, then `meshtastic --host localhost`) |
| `tools/gen-adapters.mjs` | Regenerates `web/adapters.js` from the firmware's `bin/config.d/lora-*.yaml` |

## Repository layout

| Path | What it is |
| --- | --- |
| `web/app.html`, `app.js`, `app.css` | The app (built to `_site/index.html`) |
| `web/app-runtime.js` | Runs the node: the wasm firmware, the stick, the loop, storage |
| `web/app-store.js`, `app-util.js`, `reactions.js`, `traceroute.js`, `radio-monitor.js` | Chat history, helpers and features, unit-tested in `test/` |
| `web/transport-wasm.js` | The `@meshtastic/core` transport over the node's API exports |
| `web/fs-setup.js`, `node-files.js` | Persistent storage, backup and restore of the node's files |
| `web/install.html`, `install.js`, `pwa.js`, `sw.js`, `manifest.webmanifest`, `img/` | Installing as an app, and offline use |
| `web/adapters.js` | CH341 stick presets, generated from the firmware's configs |
| `src/ch341.js`, `src/protocol.js` | The WebUSB CH341 driver and its framing |
| `wasm/bridge.js`, `wasm/build_node.sh` | The JavaScript side of the firmware's WebUSB backend; the firmware build wrapper |
| `patches/` | The firmware patches |
| `tools/` | Site build, dev server, headless runner, CLI bridge, adapter generator |

## Credits

stik.cc started as a fork of
[meshtastic/meshtasticd-wasm-node](https://github.com/meshtastic/meshtasticd-wasm-node) by
Ben Meadors and the Meshtastic contributors, which first ran the Meshtastic node as
WebAssembly over WebUSB. Its history is kept in this repository. The app, its features and
the firmware patches were added on top.

It is built on:

| Project | Used for | License |
| --- | --- | --- |
| [meshtastic/meshtasticd-wasm-node](https://github.com/meshtastic/meshtasticd-wasm-node) | The WebUSB runtime, CH341 driver, build and dev tools this started from | GPL-3.0-or-later |
| [meshtastic/firmware](https://github.com/meshtastic/firmware) | The node firmware, compiled into `meshnode.wasm`; the stick presets in `web/adapters.js` come from its configs | GPL-3.0 |
| [meshtastic/platform-wasm](https://github.com/meshtastic/platform-wasm) | The PlatformIO platform that builds the firmware for WebAssembly | GPL-3.0-or-later |
| [@meshtastic/core](https://www.npmjs.com/package/@meshtastic/core) | The SDK the app uses to talk to the node | GPL-3.0-only |
| [framework-portduino](https://github.com/meshtastic/framework-portduino) | The Arduino-on-desktop layer the firmware's desktop build runs on | LGPL-2.1 |
| [RadioLib](https://github.com/jgromes/RadioLib) | The LoRa radio driver, in the firmware | MIT |
| [Nanopb](https://github.com/nanopb/nanopb) | Protocol Buffers, in the firmware | zlib |
| [Crypto](https://github.com/meshtastic/Crypto), [ErriezCRC32](https://github.com/Erriez/ErriezCRC32), [ArduinoThread](https://github.com/meshtastic/ArduinoThread), [arduino-fsm](https://github.com/jonblack/arduino-fsm), [Melopero RV3028](https://github.com/melopero/Melopero_RV-3028_Arduino_Library) | Libraries in the firmware | MIT |
| [OneButton](https://github.com/mathertel/OneButton) | Library in the firmware | BSD-3-Clause |
| [TinyGPSPlus](https://github.com/mikalhart/TinyGPSPlus) | Library in the firmware | LGPL-2.1-or-later |
| [Emscripten](https://emscripten.org) | Compiles the firmware; its runtime is part of `meshnode.mjs` | MIT / University of Illinois NCSA |
| [crc](https://github.com/alexgorbatchev/crc) | Checksums, bundled with the SDK | MIT |
| [esbuild](https://esbuild.github.io) | Bundles the site (build only) | MIT |

The firmware's own list of dependencies is in its `platformio.ini`.

## License

GPL-3.0-or-later, like the project it started from. See [LICENSE](LICENSE). A built copy of
the site also contains the components listed above, under their own licenses; because
`@meshtastic/core` is GPL-3.0-only, the site as a whole is distributed under GPL-3.0.

This program comes with no warranty.

## Trademarks

Meshtastic® is a registered trademark of Meshtastic LLC. Meshtastic software components are
released under various licenses, see GitHub for details. No warranty is provided - use at
your own risk.

stik.cc is not affiliated with or endorsed by the Meshtastic project.
