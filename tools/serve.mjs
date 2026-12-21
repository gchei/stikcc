// Zero-dependency static server for the WebUSB demo + (later) the wasm build.
// WebUSB requires a secure context; http://localhost qualifies.
//
//   node tools/serve.mjs [port]   ->   http://localhost:8080/web/
//
// It serves the whole repo, so it answers this computer only: it listens on the
// loopback addresses, answers only requests addressed to localhost (a web page can't
// reach it by pointing its own domain at 127.0.0.1), and never serves hidden files
// or folders such as .git.
//
// COOP/COEP are sent so SharedArrayBuffer is available if a future build ever
// needs it; they don't affect WebUSB. Override with COOP_COEP=0 if they get in
// the way (e.g. loading cross-origin assets).
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const rawPort = process.argv[2] ?? process.env.PORT ?? "8080";
let PORT = Number(rawPort);
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
  console.warn(`ignoring invalid port "${rawPort}" — falling back to 8080`);
  PORT = 8080;
}
const CROSS_ORIGIN_ISOLATE = process.env.COOP_COEP !== "0";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

// The names a browser on this computer uses for it.
const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

async function handle(req, res) {
  try {
    const name = (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
    if (!LOCAL_NAMES.has(name)) {
      res.writeHead(403).end("forbidden");
      return;
    }
    let path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    // Never serve hidden files or folders (.git, .env, ...): "not found", not "forbidden".
    if (path.split("/").some((part) => part.startsWith("."))) {
      res.writeHead(404).end("not found");
      return;
    }
    if (path === "/") path = "/web/index.html";
    // Prevent path traversal outside ROOT.
    const filePath = normalize(join(ROOT, path));
    if (!filePath.startsWith(ROOT)) {
      res.writeHead(403).end("forbidden");
      return;
    }
    let target = filePath;
    if ((await stat(target)).isDirectory()) target = join(target, "index.html");

    const body = await readFile(target);
    // Dev server: never cache. We rebuild wasm/JS constantly; a stale cached
    // bundle (e.g. an old meshnode.wasm or meshtastic-core.js) silently serving
    // after a rebuild has bitten us twice. Always serve fresh.
    const headers = {
      "Content-Type": MIME[extname(target)] || "application/octet-stream",
      "Cache-Control": "no-store, must-revalidate",
    };
    if (CROSS_ORIGIN_ISOLATE) {
      headers["Cross-Origin-Opener-Policy"] = "same-origin";
      headers["Cross-Origin-Embedder-Policy"] = "require-corp";
    }
    res.writeHead(200, headers).end(body);
  } catch (e) {
    if (e.code === "ENOENT") res.writeHead(404).end("not found");
    else {
      res.writeHead(500).end("server error");
      console.error(e);
    }
  }
}

/** Listens on one address; resolves with the port (useful when PORT is 0). */
function listen(host, port) {
  return new Promise((resolve, reject) => {
    const server = createServer(handle);
    server.once("error", reject);
    server.listen(port, host, () => resolve(server.address().port));
  });
}

// Loopback only, IPv4 and IPv6: "localhost" may resolve to either.
const port = await listen("127.0.0.1", PORT);
try {
  await listen("::1", port);
} catch (e) {
  if (e.code !== "EADDRNOTAVAIL" && e.code !== "EAFNOSUPPORT") throw e; // no IPv6 here
}
console.log(`serving ${ROOT} to this computer only`);
console.log(`open  http://localhost:${port}/web/   (Chromium, for WebUSB)`);
