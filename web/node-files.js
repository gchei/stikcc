// Reading and replacing the firmware's file tree (/meshdata) in the Emscripten FS,
// for backup and restore. Plain JS over the FS API: no wasm calls.

export const NODE_ROOT = "/meshdata";

const children = (FS, dir) => FS.readdir(dir).filter((n) => n !== "." && n !== "..");

/** Every file under root, as { "prefs/config.proto": Uint8Array, ... }. */
export function readTree(FS, root = NODE_ROOT) {
  const files = {};
  const walk = (dir, rel) => {
    for (const name of children(FS, dir)) {
      const path = `${dir}/${name}`;
      const relPath = rel ? `${rel}/${name}` : name;
      if (FS.isDir(FS.stat(path).mode)) walk(path, relPath);
      else files[relPath] = FS.readFile(path); // a copy, not a view into the FS
    }
  };
  walk(root, "");
  return files;
}

/** Deletes everything under root, then writes files ({ relPath: Uint8Array }) there. */
export function replaceTree(FS, files, root = NODE_ROOT) {
  const wipe = (dir) => {
    for (const name of children(FS, dir)) {
      const path = `${dir}/${name}`;
      if (FS.isDir(FS.stat(path).mode)) {
        wipe(path);
        FS.rmdir(path);
      } else FS.unlink(path);
    }
  };
  wipe(root);
  for (const [relPath, bytes] of Object.entries(files)) {
    const parts = relPath.split("/");
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      dir = `${dir}/${part}`;
      if (!FS.analyzePath(dir).exists) FS.mkdir(dir);
    }
    FS.writeFile(`${root}/${relPath}`, bytes);
  }
}
