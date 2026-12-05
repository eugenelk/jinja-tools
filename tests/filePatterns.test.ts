import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { matchesJinjaFile } from "../src/filePatterns";

test("the extension manifest configures *.jinja as the default pattern", () => {
   const manifest = JSON.parse(readFileSync("package.json", "utf8"));
   const defaultPatterns =
      manifest.contributes.configuration.properties["jinjaTools.filePatterns"].default;

   assert.deepEqual(defaultPatterns, ["*.jinja"]);
});

test("matches the default Jinja suffix including compound filenames", () => {
   assert.equal(matchesJinjaFile("/templates/page.jinja", ["*.jinja"]), true);
   assert.equal(matchesJinjaFile("/templates/page.html.jinja", ["*.jinja"]), true);
   assert.equal(matchesJinjaFile("C:\\templates\\page.jinja", ["*.jinja"]), true);
   assert.equal(matchesJinjaFile("/templates/page.html", ["*.jinja"]), false);
});

test("matches custom patterns case-insensitively and supports wildcards", () => {
   assert.equal(matchesJinjaFile("EMAIL.J2", ["*.jinja", "*.j?"]), true);
   assert.equal(matchesJinjaFile("page.html.jinja", ["*.html.jinja"]), true);
});

test("does not match empty patterns or directory-only matches", () => {
   assert.equal(matchesJinjaFile("page.jinja", ["", "   "]), false);
   assert.equal(matchesJinjaFile("/templates/page.html", ["templates/*"]), false);
});
