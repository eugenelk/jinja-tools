import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Jinja delimiters are bracket pairs for matching, but are not colorized by nesting depth", () => {
   const config = JSON.parse(readFileSync("src/language-configuration.json", "utf8"));
   const brackets: string[][] = config.brackets;
   const colorized: string[][] = config.colorizedBracketPairs;

   for (const pair of [["{#", "#}"], ["{%", "%}"], ["{{", "}}"], ["{", "}"], ["[", "]"], ["(", ")"]]) {
      assert.ok(brackets.some((bracket) => bracket[0] === pair[0] && bracket[1] === pair[1]), `${pair.join(" ")} is a bracket pair`);
   }

   // Bracket colours follow how deeply a pair is nested, so a delimiter inside JSON braces would not look like one at the top
   // level. Only the code brackets are colorized; the delimiters get one fixed colour from the grammar.
   assert.deepEqual(colorized, [["{", "}"], ["[", "]"], ["(", ")"]]);
   for (const delimiter of ["{#", "{%", "{{"]) {
      assert.equal(
         colorized.some((pair) => pair.includes(delimiter)),
         false,
         `${delimiter} is not colorized by nesting depth`,
      );
   }
});
