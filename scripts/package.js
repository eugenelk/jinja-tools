/**
 * Builds the VSIX with the compiled sources placed in `src/`.
 *
 * Development builds go to `_build/out`. For packaging, the extension is
 * staged in `_build/package` so the VSIX contains `src/*.js` rather than
 * `_build/out/src/*.js`.
 *
 * Steps: compile `src` into the staging folder, copy the runtime files,
 * point `main` at `./src/extension.js`, then run `vsce package` from the
 * staging folder and write the VSIX to `_release`.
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
for (const file of ["README.md", "LICENSE", ".vscodeignore"]) {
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

   // `vsce package` only reports folder-level file counts, so list every file first.
   console.log("Files included in the package:");
   execFileSync(process.execPath, [vsce, "ls"], { cwd: stage, stdio: "inherit" });

   execFileSync(
      process.execPath,
      [vsce, "package", "--out", path.join(release, "jinja-tools.vsix")],
      { cwd: stage, stdio: "inherit" }
   );
}
