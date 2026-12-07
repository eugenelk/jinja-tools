import assert from "node:assert/strict";
import test from "node:test";
import { FoldRange } from "../src/folding";
import { resolveSavedFolds, shiftSavedFolds, updateSavedFolds } from "../src/foldState";

const range = (start: number, end: number): FoldRange => ({ start, end, kind: "region" });

function textOf(lines: string[]): (line: number) => string {
   return (line) => lines[line];
}

test("detects a fold when the line after a visible range start is hidden", () => {
   const lines = ["{% if a %}", "x", "y", "{% endif %}", "{% if b %}", "z", "{% endif %}", "tail"];
   const ranges = [range(0, 2), range(4, 5)];

   // Lines 1-2 are folded away; the second block is open.
   const folded = updateSavedFolds([], ranges, [{ start: 0, end: 0 }, { start: 3, end: 7 }], textOf(lines));
   assert.deepEqual(folded, [{ line: 0, text: "{% if a %}" }]);

   // Unfolding it makes the whole viewport contiguous again.
   assert.deepEqual(updateSavedFolds(folded, ranges, [{ start: 0, end: 7 }], textOf(lines)), []);
});

test("keeps folds that cannot be judged from the viewport", () => {
   const lines = Array.from({ length: 40 }, (_, line) => `line ${line}`);
   const ranges = [range(2, 6), range(30, 35)];
   const saved = [{ line: 2, text: "line 2" }];

   // Scrolled far below the first range: it keeps its saved state.
   assert.deepEqual(updateSavedFolds(saved, ranges, [{ start: 20, end: 39 }], textOf(lines)), saved);

   // A range starting on the last visible line cannot be judged either.
   assert.deepEqual(updateSavedFolds([], [range(10, 14)], [{ start: 0, end: 10 }], textOf(lines)), []);

   // No visible ranges, for example while the editor is hidden.
   assert.deepEqual(updateSavedFolds(saved, ranges, [], textOf(lines)), saved);
});

test("keeps folds nested in a folded parent and drops folds whose range disappeared", () => {
   const lines = ["parent", "child", "inner", "end", "next"];
   const nested = [range(0, 3), range(1, 2)];
   const saved = [{ line: 1, text: "child" }];

   // Parent folded: the parent is saved, and the hidden child keeps its saved state.
   assert.deepEqual(updateSavedFolds(saved, nested, [{ start: 0, end: 0 }, { start: 4, end: 4 }], textOf(lines)), [
      { line: 0, text: "parent" },
      { line: 1, text: "child" },
   ]);
   // No range starts at line 1 any more and the line is visible: the entry is stale.
   assert.deepEqual(updateSavedFolds(saved, [range(0, 3)], [{ start: 0, end: 4 }], textOf(lines)), []);
});

test("shifts saved folds below an edit and drops folds on removed lines", () => {
   const saved = [
      { line: 2, text: "a" },
      { line: 5, text: "b" },
      { line: 9, text: "c" },
   ];

   // Two lines inserted at line 3.
   assert.deepEqual(shiftSavedFolds(saved, { startLine: 3, endLine: 3, insertedBreaks: 2 }), [
      { line: 2, text: "a" },
      { line: 7, text: "b" },
      { line: 11, text: "c" },
   ]);
   // Lines 4-6 replaced by a single line: the fold on line 5 is removed, later ones move up.
   assert.deepEqual(shiftSavedFolds(saved, { startLine: 4, endLine: 6, insertedBreaks: 0 }), [
      { line: 2, text: "a" },
      { line: 7, text: "c" },
   ]);
});

test("restores folds by line and text, relocating them when the file changed", () => {
   const lines = ["intro", "{% if a %}", "x", "{% endif %}", "{% for i in l %}", "y", "{% endfor %}"];
   const ranges = [range(1, 2), range(4, 5)];

   assert.deepEqual(
      resolveSavedFolds([{ line: 1, text: "{% if a %}" }, { line: 4, text: "{% for i in l %}" }], ranges, textOf(lines)),
      [1, 4],
   );
   // The for loop moved down two lines since it was saved.
   assert.deepEqual(resolveSavedFolds([{ line: 2, text: "{% for i in l %}" }], ranges, textOf(lines)), [4]);
   // Nothing with the saved text exists any more.
   assert.deepEqual(resolveSavedFolds([{ line: 1, text: "{% if gone %}" }], ranges, textOf(lines)), []);
   // Two identical saved folds map to two different ranges.
   const twins = ["{% if a %}", "x", "{% endif %}", "{% if a %}", "y", "{% endif %}"];
   assert.deepEqual(
      resolveSavedFolds([{ line: 0, text: "{% if a %}" }, { line: 3, text: "{% if a %}" }], [range(0, 1), range(3, 4)], textOf(twins)),
      [0, 3],
   );
});
