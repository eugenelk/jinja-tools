/** What a GNU makefile symbol is, which decides how it is shown. */
export type MakeSymbolKind = "rule" | "variable" | "define" | "include" | "conditional" | "directive";

/** A makefile construct found in text, positioned by text offsets. */
export interface MakeSymbol {
   name: string;
   /** Secondary text such as a rule's prerequisites or a variable's assignment. */
   detail: string;
   kind: MakeSymbolKind;
   start: number;
   end: number;
   selectionStart: number;
   selectionEnd: number;
}

interface LogicalLine {
   start: number;
   end: number;
   /** The masked text of the line with backslash-newline joins blanked, so offsets stay valid. */
   text: string;
}

const conditionalHeads = new Set(["ifeq", "ifneq", "ifdef", "ifndef"]);
const includeKeywords = new Set(["include", "-include", "sinclude"]);
const plainDirectives = new Set(["vpath", "unexport", "undefine", "load", "-load"]);
const modifiers = /^(?:export|override|private)[ \t]+/;
// A recipe line that starts with a Jinja expression that renders a tab, such as `{{ TAB }}` or `{{ mac.TAB() }}`.
const templateRecipePrefix = /^\{\{[^}]*(?:\btab\b|\\t)/i;

/**
 * Builds the outline of GNU makefile text that may be malformed.
 *
 * The parser never fails. It is meant for a template with its Jinja syntax blanked out
 * (see `maskJinja` with `"word"`), where statements leave repeated and incomplete lines.
 * It recognizes rules (explicit, pattern, static pattern and double-colon) with their
 * recipes, special targets such as `.PHONY`, variable assignments (`=`, `:=`, `::=`, `:::=`,
 * `?=`, `+=` and `!=`, with `export`, `override` and `private`), `define` blocks,
 * `include`, `-include` and `sinclude`, the conditionals `ifeq`, `ifneq`, `ifdef` and
 * `ifndef` with their `else` branches, and `vpath`, `unexport`, `undefine` and `load`. A rule spans its line and the recipe lines that follow it. A recipe line starts
 * with a tab, or in a template with a Jinja expression that renders one, such as `{{ TAB }}`.
 * A conditional block spans from its `if` line to `endif`, and each `else` branch to the next
 * branch, so the items inside nest under them; `endif` itself is not listed. Recipes,
 * comments and the bodies of `define` blocks are skipped.
 *
 * @param masked Text with Jinja syntax replaced by filler of the same length.
 * @param original The unmasked text, used for names and previews so they keep their Jinja
 * expressions, such as `{{ pkg._name }}_CFLAGS`. Defaults to `masked`.
 * @returns The symbols in document order, parents first, with ranges in offsets of `original`.
 */
export function buildMakeOutline(masked: string, original: string = masked): MakeSymbol[] {
   const symbols: MakeSymbol[] = [];
   const open: Array<{ root: MakeSymbol; branch: MakeSymbol }> = [];
   let rule: MakeSymbol | undefined;
   let define: { symbol: MakeSymbol; depth: number } | undefined;

   const preview = (start: number, end: number, maxLength = 40): string => {
      const value = original.slice(start, end).replace(/\\(?:\r\n|\n|\r)/g, " ").replace(/\s+/g, " ").trim();
      return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
   };

   for (const line of splitLogicalLines(masked)) {
      const { start, end } = line;

      if (define) {
         if (/^[ \t]*define\b/.test(line.text)) {
            define.depth += 1;
         } else if (/^[ \t]*endef\b/.test(line.text)) {
            define.depth -= 1;
            if (define.depth === 0) {
               define.symbol.end = end;
               define = undefined;
            }
         }
         continue;
      }

      if (line.text.trim() === "") {
         continue;
      }
      if (line.text[0] === "\t" || templateRecipePrefix.test(original.slice(start, end))) {
         if (rule) {
            rule.end = end;
         }
         continue;
      }

      const code = line.text.slice(0, commentStart(line.text));
      if (code.trim() === "") {
         continue;
      }
      rule = undefined;

      // The part of the line after any `export`, `override` and `private` modifiers.
      let offset = code.length - code.trimStart().length;
      let modifierText = "";
      for (let match = modifiers.exec(code.slice(offset)); match; match = modifiers.exec(code.slice(offset))) {
         modifierText += `${match[0].trim()} `;
         offset += match[0].length;
      }
      const body = code.slice(offset);
      const keyword = /^[-\w]+/.exec(body)?.[0] ?? "";
      const isAssignment = /^[\w.-]+[ \t]*(?:::?:?|\?|\+|!)?=/.test(body);
      const bodyStart = start + offset;
      const trimmedEnd = start + code.trimEnd().length;
      const directive = (kind: MakeSymbolKind, label: string): MakeSymbol => ({
         name: label.length > 60 ? `${label.slice(0, 59)}…` : label,
         detail: "",
         kind,
         start,
         end,
         selectionStart: bodyStart,
         selectionEnd: trimmedEnd,
      });

      if (!isAssignment && conditionalHeads.has(keyword)) {
         const symbol = directive("conditional", preview(bodyStart, trimmedEnd, 60));
         symbol.end = original.length;
         symbols.push(symbol);
         open.push({ root: symbol, branch: symbol });
      } else if (!isAssignment && keyword === "else") {
         const top = open[open.length - 1];
         if (top) {
            const symbol = directive("conditional", preview(bodyStart, trimmedEnd, 60));
            symbol.end = original.length;
            if (top.branch !== top.root) {
               top.branch.end = start;
            }
            top.branch = symbol;
            symbols.push(symbol);
         }
      } else if (!isAssignment && keyword === "endif") {
         const top = open.pop();
         if (top) {
            top.root.end = end;
            if (top.branch !== top.root) {
               top.branch.end = start;
            }
         }
      } else if (!isAssignment && keyword === "define") {
         const name = body.slice(keyword.length).replace(/[ \t]*(?:::?:?|\?|\+|!)?=.*$/, "");
         const nameStart = bodyStart + keyword.length + (name.length - name.trimStart().length);
         if (name.trim()) {
            const symbol: MakeSymbol = {
               name: preview(nameStart, nameStart + name.trim().length, 60),
               detail: modifierText ? `${modifierText}define` : "define",
               kind: "define",
               start,
               end: original.length,
               selectionStart: nameStart,
               selectionEnd: nameStart + name.trim().length,
            };
            symbols.push(symbol);
            define = { symbol, depth: 1 };
         }
      } else if (!isAssignment && includeKeywords.has(keyword) && body.slice(keyword.length).trim()) {
         symbols.push(directive("include", preview(bodyStart, trimmedEnd, 60)));
      } else if (!isAssignment && plainDirectives.has(keyword)) {
         symbols.push(directive("directive", preview(bodyStart, trimmedEnd, 60)));
      } else {
         const found = findOperator(body);
         if (!found) {
            continue;
         }
         const nameStart = bodyStart + (found.name.length - found.name.trimStart().length);
         const name = found.name.trim();
         if (!name) {
            continue;
         }
         const nameEnd = nameStart + name.length;
         const afterOperator = bodyStart + found.after;
         if (found.kind === "variable") {
            symbols.push({
               name: preview(nameStart, nameEnd, 60),
               detail: `${modifierText}${found.operator} ${preview(afterOperator, trimmedEnd)}`.trimEnd(),
               kind: "variable",
               start,
               end,
               selectionStart: nameStart,
               selectionEnd: nameEnd,
            });
         } else {
            const special = /^\.[A-Z_]+$/.test(name);
            const symbol: MakeSymbol = {
               name: preview(nameStart, nameEnd, 60),
               detail: preview(afterOperator, trimmedEnd),
               kind: special ? "directive" : "rule",
               start,
               end,
               selectionStart: nameStart,
               selectionEnd: nameEnd,
            };
            symbols.push(symbol);
            rule = symbol;
         }
      }
   }

   return symbols;
}

// Joins physical lines that end in an odd number of backslashes into one logical line.
function splitLogicalLines(text: string): LogicalLine[] {
   const lines: LogicalLine[] = [];
   const physical = /[^\r\n]*(?:\r\n|\n|\r|$)/g;
   let current: LogicalLine | undefined;
   for (let match = physical.exec(text); match && match[0] !== ""; match = physical.exec(text)) {
      const content = match[0].replace(/[\r\n]+$/, "");
      const eol = match[0].slice(content.length);
      const continues = eol !== "" && /(?:^|[^\\])(?:\\\\)*\\$/.test(content);
      const piece = continues ? content.slice(0, -1) + " ".repeat(1 + eol.length) : content;
      if (current) {
         current.text += piece;
         current.end = match.index + content.length;
      } else {
         current = { start: match.index, end: match.index + content.length, text: piece };
      }
      if (!continues) {
         lines.push(current);
         current = undefined;
      }
   }
   if (current) {
      lines.push(current);
   }
   return lines;
}

// Marks the characters that are outside every `$(...)` and `${...}` reference.
function topLevel(text: string): boolean[] {
   const result: boolean[] = [];
   const closers: string[] = [];
   for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      result.push(closers.length === 0);
      if (char === "$" && text[index + 1] === "$") {
         result.push(closers.length === 0);
         index += 1;
      } else if (char === "$" && (text[index + 1] === "(" || text[index + 1] === "{")) {
         closers.push(text[index + 1] === "(" ? ")" : "}");
         result.push(false);
         index += 1;
      } else if (closers.length > 0 && (char === "(" || char === "{")) {
         closers.push(char === "(" ? ")" : "}");
      } else if (closers.length > 0 && char === closers[closers.length - 1]) {
         closers.pop();
      }
   }
   return result;
}

// The offset of the `#` that starts a comment, or the text length when there is none.
function commentStart(text: string): number {
   const top = topLevel(text);
   for (let index = 0; index < text.length; index += 1) {
      if (text[index] === "#" && top[index] && text[index - 1] !== "\\") {
         return index;
      }
   }
   return text.length;
}

// Finds the first top-level `=` or `:` of a line: a variable assignment or a rule.
function findOperator(
   text: string,
): { kind: "variable" | "rule"; name: string; operator: string; after: number } | undefined {
   const top = topLevel(text);
   for (let index = 0; index < text.length; index += 1) {
      if (!top[index]) {
         continue;
      }
      const char = text[index];
      if (char === "=") {
         const prefix = /(?:::?:?|\?|\+|!)$/.exec(text.slice(0, index))?.[0] ?? "";
         return {
            kind: "variable",
            name: text.slice(0, index - prefix.length),
            operator: `${prefix}=`,
            after: index + 1,
         };
      }
      if (char === ":") {
         const assignment = /^:{1,3}=/.exec(text.slice(index));
         if (assignment) {
            return { kind: "variable", name: text.slice(0, index), operator: assignment[0], after: index + assignment[0].length };
         }
         const length = text[index + 1] === ":" ? 2 : 1;
         return { kind: "rule", name: text.slice(0, index), operator: ":".repeat(length), after: index + length };
      }
   }
   return undefined;
}
