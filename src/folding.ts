import { TemplateTag, getTemplateTags } from "./templateSymbols";

/** A foldable range of whole lines, zero-based and inclusive. */
export interface FoldRange {
   start: number;
   end: number;
   /** `comment` for `{# ... #}` comments, otherwise `region`. */
   kind: "region" | "comment";
}

// Block tags that are closed by `end<name>`.
const blockKeywords = new Set([
   "if",
   "for",
   "macro",
   "call",
   "block",
   "filter",
   "with",
   "autoescape",
   "trans",
   "raw",
   "set",
]);

// Tags that end one branch of an `if` or `for` block and start the next.
const branchKeywords = new Set(["elif", "else"]);

const tabWidth = 4;

/**
 * Computes the foldable ranges of a Jinja template.
 *
 * The result combines, in priority order:
 * 1. Jinja tags that span several lines, including `{# ... #}` comments. The last
 *    line of a multi-line `{% ... %}` statement stays visible.
 * 2. Jinja blocks: the lines between a block tag and its `end` tag, such as
 *    `{% if %}` and `{% endif %}`. `elif` and `else` split an `if` or `for`
 *    block into one range per branch. The block tag and the `end` tag stay visible.
 * 3. Indentation, so the template text around the Jinja tags, for example HTML or
 *    JSON, folds as it would without this provider.
 *
 * Ranges that share a start line keep the higher-priority one, and ranges that
 * would partially overlap an already accepted range are dropped.
 *
 * @param text Full template text.
 * @param includeIndentation Whether to add the indentation ranges (default true). With
 * false only Jinja ranges are returned; they are exactly the Jinja ranges of the full
 * result, because indentation ranges never displace them.
 * @returns Non-overlapping, properly nested ranges sorted by start line.
 */
export function getFoldRanges(text: string, includeIndentation = true): FoldRange[] {
   const lineStarts = getLineStarts(text);
   const tags = getTemplateTags(text);

   const candidates: Array<FoldRange & { priority: number }> = [];
   const add = (start: number, end: number, kind: FoldRange["kind"], priority: number): void => {
      if (end > start) {
         candidates.push({ start, end, kind, priority });
      }
   };

   for (const tag of tags) {
      const start = lineAt(lineStarts, tag.start);
      // A statement's last line stays visible: a block that follows begins on that line.
      const end = lineAt(lineStarts, tag.end - 1) - (tag.kind === "statement" ? 1 : 0);
      add(start, end, tag.kind === "comment" ? "comment" : "region", 0);
   }
   for (const range of getBlockRanges(tags, lineStarts)) {
      add(range.start, range.end, "region", 1);
   }
   if (includeIndentation) {
      for (const range of getIndentationRanges(text)) {
         add(range.start, range.end, "region", 2);
      }
   }

   return nest(candidates);
}

/** Which regions a fold or unfold command applies to. */
export type FoldScope = "jinja" | "target" | "all";

/**
 * Returns the start lines of the fold ranges in a scope.
 *
 * - `jinja`: multi-line Jinja tags and blocks only.
 * - `target`: the other regions, which are the render target's structure (JSON, HTML,
 *   XML, YAML or plain text) found by indentation.
 * - `all`: both.
 *
 * @param text Full template text.
 * @param scope Regions to include.
 * @returns Zero-based start lines in ascending order.
 */
export function getFoldStartLines(text: string, scope: FoldScope): number[] {
   const jinja = new Set(getFoldRanges(text, false).map((range) => range.start));
   return getFoldRanges(text)
      .map((range) => range.start)
      .filter((line) => (scope === "all" ? true : scope === "jinja" ? jinja.has(line) : !jinja.has(line)));
}

function getBlockRanges(tags: readonly TemplateTag[], lineStarts: readonly number[]): FoldRange[] {
   const ranges: FoldRange[] = [];
   const stack: Array<{ keyword: string; segmentStart: number }> = [];
   let rawOpen = false;

   for (const tag of tags) {
      if (tag.kind !== "statement") {
         continue;
      }

      const body = tag.body.trim();
      const keyword = /^[A-Za-z_]\w*/.exec(body)?.[0];
      if (!keyword) {
         continue;
      }

      // Nothing inside a raw block is Jinja.
      if (rawOpen) {
         if (keyword !== "endraw") {
            continue;
         }
         rawOpen = false;
      }

      const tagStartLine = lineAt(lineStarts, tag.start);
      const tagEndLine = lineAt(lineStarts, tag.end - 1);

      if (keyword.startsWith("end")) {
         const opening = keyword.slice(3);
         const index = findLastIndex(stack, (entry) => entry.keyword === opening);
         if (index >= 0) {
            ranges.push({ start: stack[index].segmentStart, end: tagStartLine - 1, kind: "region" });
            stack.length = index;
         }
      } else if (branchKeywords.has(keyword)) {
         const top = stack[stack.length - 1];
         if (top && (top.keyword === "if" || top.keyword === "for")) {
            ranges.push({ start: top.segmentStart, end: tagStartLine - 1, kind: "region" });
            top.segmentStart = tagEndLine;
         }
      } else if (blockKeywords.has(keyword) && !isInlineSet(keyword, body)) {
         stack.push({ keyword, segmentStart: tagEndLine });
         rawOpen = keyword === "raw";
      }
   }

   return ranges;
}

// `{% set x = 1 %}` is a statement; only `{% set x %}` opens a block closed by `endset`.
function isInlineSet(keyword: string, body: string): boolean {
   return keyword === "set" && body.includes("=");
}

function getIndentationRanges(text: string): FoldRange[] {
   const lines = text.split(/\r\n|\r|\n/);
   const indents = lines.map((line) => (line.trim() ? measureIndent(line) : -1));
   const ranges: FoldRange[] = [];
   const open: Array<{ line: number; indent: number }> = [];

   const closeTo = (indent: number, nextLine: number): void => {
      while (open.length > 0 && open[open.length - 1].indent >= indent) {
         const entry = open.pop()!;
         let end = nextLine - 1;
         while (end > entry.line && indents[end] < 0) {
            end -= 1;
         }
         ranges.push({ start: entry.line, end, kind: "region" });
      }
   };

   for (let line = 0; line < lines.length; line += 1) {
      if (indents[line] < 0) {
         continue;
      }
      closeTo(indents[line], line);
      open.push({ line, indent: indents[line] });
   }
   closeTo(-1, lines.length);

   return ranges;
}

function measureIndent(line: string): number {
   let width = 0;
   for (const character of line) {
      if (character === " ") {
         width += 1;
      } else if (character === "\t") {
         width += tabWidth;
      } else {
         break;
      }
   }
   return width;
}

// Accepts ranges in priority order, skipping any that share a start line with, or
// partially overlap, a range that was already accepted.
function nest(candidates: Array<FoldRange & { priority: number }>): FoldRange[] {
   const byPriority = [...candidates].sort(
      (left, right) => left.priority - right.priority || left.start - right.start || right.end - left.end,
   );
   const accepted: FoldRange[] = [];

   for (const range of byPriority) {
      const conflicts = accepted.some(
         (other) =>
            other.start === range.start ||
            (other.start < range.start && range.start <= other.end && range.end > other.end) ||
            (range.start < other.start && other.start <= range.end && other.end > range.end),
      );
      if (!conflicts) {
         accepted.push({ start: range.start, end: range.end, kind: range.kind });
      }
   }
   return accepted.sort((left, right) => left.start - right.start);
}

function getLineStarts(text: string): number[] {
   const starts = [0];
   for (let index = 0; index < text.length; index += 1) {
      if (text[index] === "\n") {
         starts.push(index + 1);
      }
   }
   return starts;
}

function lineAt(lineStarts: readonly number[], offset: number): number {
   let low = 0;
   let high = lineStarts.length - 1;
   while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (lineStarts[middle] <= offset) {
         low = middle;
      } else {
         high = middle - 1;
      }
   }
   return low;
}

function findLastIndex<T>(items: readonly T[], predicate: (item: T) => boolean): number {
   for (let index = items.length - 1; index >= 0; index -= 1) {
      if (predicate(items[index])) {
         return index;
      }
   }
   return -1;
}
