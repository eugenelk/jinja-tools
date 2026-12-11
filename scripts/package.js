/**
 * Builds the VSIX with the compiled sources placed in `src/`.
 *
 * Development builds go to `_build/out`. For packaging, the extension is
 * staged in `_build/package` so the VSIX contains `src/*.js` rather than
 * `_build/out/src/*.js`.
 *
 * Steps: compile `src` into the staging folder, copy the runtime files,
 * point `main` at `./src/extension.js`, then run `vsce package` from the
 * staging folder and write the VSIX to `_release`, then print the entries
 * actually stored in the VSIX.
 *
 * Pass `--stage-only` to stop after staging, without creating the VSIX.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const stage = path.join(root, "_build", "package");
const release = path.join(root, "_release");
const stageOnly = process.argv.includes("--stage-only");

fs.rmSync(stage, { recursive: true, force: true });

execFileSync(
   process.execPath,
   [require.resolve("typescript/bin/tsc"), "-p", "tsconfig.package.json"],
   { cwd: root, stdio: "inherit" }
);

for (const file of ["jinja.tmLanguage.json", "language-configuration.json"]) {
   fs.copyFileSync(path.join(root, "src", file), path.join(stage, "src", file));
}
for (const file of ["README.md", "changelog.md", "LICENSE", ".vscodeignore"]) {
   fs.copyFileSync(path.join(root, file), path.join(stage, file));
}
fs.cpSync(path.join(root, "media"), path.join(stage, "media"), { recursive: true });

const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
manifest.main = "./src/extension.js";
delete manifest.scripts;
delete manifest.devDependencies;
fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify(manifest, null, 3));

if (!stageOnly) {
   const vsce = path.join(root, "node_modules", "@vscode", "vsce", "vsce");
   fs.mkdirSync(release, { recursive: true });

   const vsix = path.join(release, "jinja-tools.vsix");
   execFileSync(process.execPath, [vsce, "package", "--out", vsix], { cwd: stage, stdio: "inherit" });

   // `vsce package` only reports folder-level file counts, so list the real archive entries.
   const entries = listZipEntries(vsix);
   console.log(`\nContents of ${path.relative(root, vsix)} (${entries.length} entries):`);
   printTree(entries);
}

/**
 * Prints archive entries as a tree, with files grouped under their folders.
 * @param {{name: string, size: number}[]} entries Archive file entries.
 */
function printTree(entries) {
   const rootNode = { dirs: new Map(), files: [] };
   for (const entry of entries) {
      const parts = entry.name.split("/");
      const fileName = parts.pop();
      let node = rootNode;
      for (const part of parts) {
         if (!node.dirs.has(part)) {
            node.dirs.set(part, { dirs: new Map(), files: [] });
         }
         node = node.dirs.get(part);
      }
      node.files.push({ name: fileName, size: entry.size });
   }

   const print = (node, prefix) => {
      const children = [
         ...[...node.dirs].map(([name, dir]) => ({ name: `${name}/`, dir })),
         ...node.files.map((file) => ({ name: file.name, size: file.size })),
      ];
      children.forEach((child, index) => {
         const last = index === children.length - 1;
         const size = child.dir ? "" : ` [${(child.size / 1024).toFixed(2)} KB]`;
         console.log(`${prefix}${last ? "└─ " : "├─ "}${child.name}${size}`);
         if (child.dir) {
            print(child.dir, prefix + (last ? "   " : "│  "));
         }
      });
   };
   console.log("jinja-tools.vsix");
   print(rootNode, "");
}

/**
 * Reads the central directory of a ZIP archive and returns its file entries.
 * @param {string} file Path of the archive.
 * @returns {{name: string, size: number}[]} Entry names and uncompressed sizes, sorted by name.
 */
function listZipEntries(file) {
   const buf = fs.readFileSync(file);
   let eocd = -1;
   for (let i = buf.length - 22; i >= 0; i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
         eocd = i;
         break;
      }
   }
   if (eocd < 0) {
      throw new Error(`${file} is not a valid ZIP archive.`);
   }
   const count = buf.readUInt16LE(eocd + 10);
   let pos = buf.readUInt32LE(eocd + 16);
   const entries = [];
   for (let i = 0; i < count; i++) {
      const size = buf.readUInt32LE(pos + 24);
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const name = buf.toString("utf8", pos + 46, pos + 46 + nameLen);
      if (!name.endsWith("/")) {
         entries.push({ name, size });
      }
      pos += 46 + nameLen + extraLen + commentLen;
   }
   return entries.sort((a, b) => a.name.localeCompare(b.name));
}
