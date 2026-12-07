/** What a C or C++ symbol is, which decides how it is shown. */
export type CSymbolKind =
   | "namespace"
   | "class"
   | "struct"
   | "union"
   | "enum"
   | "enum-member"
   | "function"
   | "method"
   | "variable"
   | "field"
   | "typedef"
   | "macro"
   | "constant"
   | "include"
   | "conditional"
   | "directive";

/** A declaration found in C or C++ source, positioned by text offsets. */
export interface CSymbol {
   name: string;
   /** Secondary text such as a return type, a variable's type or a macro's value. */
   detail: string;
   kind: CSymbolKind;
   start: number;
   end: number;
   selectionStart: number;
   selectionEnd: number;
}

interface Tok {
   type: "word" | "number" | "string" | "punct" | "directive";
   text: string;
   start: number;
   end: number;
}

type Scope = "global" | "class";

const typeKeywords = new Set(["class", "struct", "union", "enum"]);
const decorations = new Set(["__attribute__", "__declspec", "alignas", "_Alignas", "__asm__", "asm"]);
const statementKeywords = new Set(["friend", "return", "static_assert", "goto", "break", "continue", "delete", "case", "default", "using"]);
const accessSpecifiers = new Set(["public", "private", "protected"]);
// `#if` and its relatives open a conditional block; `#elif` and `#else` start its next branch.
const conditionalHeads = new Set(["if", "ifdef", "ifndef"]);
const conditionalBranches = new Set(["elif", "elifdef", "elifndef", "else"]);

/**
 * Builds the outline of C or C++ source that may be malformed.
 *
 * The parser never fails. It is meant for a template with its Jinja syntax blanked out
 * (see `maskJinja` with `"word"`), where statements such as `{% for %}` and `{% if %}`
 * leave repeated and incomplete declarations. It recognizes namespaces, classes, structs,
 * unions, enums and their enumerators, functions and methods (definitions and
 * prototypes), variables and fields, typedefs and `using` aliases, and every preprocessor
 * directive: `#define` macros, `#include`, the `#if` family with its `#elif` and `#else`
 * branches, and others such as `#pragma` and `#undef`. A conditional block spans from
 * `#if` to `#endif`, and each `#elif` or `#else` branch to the next branch, so the
 * declarations inside nest under them; `#endif` itself is not listed. Function bodies,
 * comments and strings are skipped.
 *
 * @param masked Text with Jinja syntax replaced by filler of the same length.
 * @param original The unmasked text, used for names and previews so they keep their Jinja
 * expressions, such as `{{ prefix }}_{{ fn.name }}`. Defaults to `masked`.
 * @returns The symbols in document order, parents first, with ranges in offsets of `original`.
 */
export function buildCOutline(masked: string, original: string = masked): CSymbol[] {
   const tokens = tokenize(masked);
   const closeOf = matchBraces(tokens);
   const symbols: CSymbol[] = [];
   let lastType = -1;

   const text = (start: number, end: number, maxLength = 60): string => {
      const value = original.slice(start, end).replace(/\s+/g, " ").trim();
      return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
   };
   // The text of tokens only, so Jinja statements between them, which are blanked out, stay out of previews.
   const join = (list: readonly Tok[], maxLength = 40): string => {
      const value = list.map((token) => original.slice(token.start, token.end)).join(" ").replace(/ :: /g, "::").replace(/\s+/g, " ");
      return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
   };
   // A Jinja expression, blanked out to a run of underscores, standing in for a whole name or declaration.
   const isPlaceholder = (token: Tok | undefined): boolean => token?.type === "word" && /^_{4,}$/.test(token.text);
   const isPunct = (token: Tok | undefined, value: string): boolean => token?.type === "punct" && token.text === value;
   const isWord = (token: Tok | undefined, value?: string): boolean => token?.type === "word" && (value === undefined || token.text === value);

   // Removes attributes, `template <...>` heads and `[[...]]` so that what is left is the declaration itself.
   const strip = (from: number, to: number): Tok[] => {
      const kept: Tok[] = [];
      let index = from;
      if (isWord(tokens[index], "template") && isPunct(tokens[index + 1], "<")) {
         let depth = 0;
         index += 1;
         for (; index < to; index += 1) {
            depth += isPunct(tokens[index], "<") ? 1 : isPunct(tokens[index], ">") ? -1 : 0;
            if (depth === 0) {
               index += 1;
               break;
            }
         }
      }
      while (index < to) {
         const token = tokens[index];
         if (token.type === "word" && decorations.has(token.text) && isPunct(tokens[index + 1], "(")) {
            index = skipGroup(index + 1, to, "(", ")") + 1;
         } else if (isPunct(token, "[") && isPunct(tokens[index + 1], "[")) {
            index = skipGroup(index, to, "[", "]") + 1;
         } else {
            kept.push(token);
            index += 1;
         }
      }
      return kept;
   };

   // Returns the index of the bracket that closes the one at `open`, or `to - 1` when it is never closed.
   const skipGroup = (open: number, to: number, opening: string, closing: string): number => {
      let depth = 0;
      for (let index = open; index < to; index += 1) {
         depth += isPunct(tokens[index], opening) ? 1 : isPunct(tokens[index], closing) ? -1 : 0;
         if (depth === 0) {
            return index;
         }
      }
      return to - 1;
   };

   const findTopLevel = (list: readonly Tok[], values: readonly string[], from = 0): number => {
      let depth = 0;
      for (let index = from; index < list.length; index += 1) {
         const token = list[index];
         if (depth === 0 && token.type === "punct" && values.includes(token.text)) {
            return index;
         }
         if (token.type === "punct") {
            depth += "([{".includes(token.text) ? 1 : ")]}".includes(token.text) ? -1 : 0;
         }
      }
      return -1;
   };

   const push = (symbol: CSymbol): number => {
      symbols.push(symbol);
      return symbols.length - 1;
   };

   const addMacro = (token: Tok): void => {
      const match = /^(#\s*define\s+)([\w$]+)(\()?/.exec(token.text);
      if (!match) {
         return;
      }
      const nameStart = token.start + match[1].length;
      const nameEnd = nameStart + match[2].length;
      const functionLike = Boolean(match[3]);
      const rest = token.text.slice(match[0].length);
      const close = functionLike ? rest.indexOf(")") : -1;
      const value = functionLike ? rest.slice(close + 1) : rest;
      push({
         name: functionLike ? `${text(nameStart, nameEnd)}(${text(nameEnd + 1, nameEnd + 1 + Math.max(close, 0), 40)})` : text(nameStart, nameEnd),
         detail: text(token.start + match[0].length + (functionLike ? close + 1 : 0), token.end, 40) || value.trim(),
         kind: functionLike ? "macro" : "constant",
         start: token.start,
         end: token.end,
         selectionStart: nameStart,
         selectionEnd: nameEnd,
      });
   };

   // A function, method or prototype: the name is the word before the first top-level "(".
   const addFunction = (prefix: readonly Tok[], endOffset: number, scope: Scope): boolean => {
      const open = findTopLevel(prefix, ["("]);
      if (open <= 0 || isPunct(prefix[open + 1], "*") || isPunct(prefix[open + 1], "^")) {
         return false;
      }

      let nameStart = open - 1;
      if (prefix[nameStart].type === "punct") {
         const operatorAt = prefix.findIndex((token, index) => index < open && isWord(token, "operator"));
         if (operatorAt < 0) {
            return false;
         }
         nameStart = operatorAt;
      } else if (prefix[nameStart].type !== "word") {
         return false;
      } else {
         while (nameStart >= 2 && isPunct(prefix[nameStart - 1], "::") && isWord(prefix[nameStart - 2])) {
            nameStart -= 2;
         }
         if (nameStart >= 1 && isPunct(prefix[nameStart - 1], "~")) {
            nameStart -= 1;
         }
      }
      // A call such as MACRO(x); has no return type, which only a constructor in a class may omit.
      if (nameStart === 0 && scope !== "class" && !isPunct(prefix[open - 1], ">")) {
         return false;
      }

      const nameEnd = prefix[open - 1].end;
      const close = skipGroupIn(prefix, open);
      const name = text(prefix[nameStart].start, nameEnd);
      const params = close > open + 1 ? text(prefix[open + 1].start, prefix[close - 1].end, 50) : "";
      push({
         name: `${name}(${params})`,
         detail: nameStart > 0 ? join(prefix.slice(0, nameStart)) : "",
         kind: scope === "class" || name.includes("::") ? "method" : "function",
         start: prefix[0].start,
         end: endOffset,
         selectionStart: prefix[nameStart].start,
         selectionEnd: nameEnd,
      });
      return true;
   };

   const skipGroupIn = (list: readonly Tok[], open: number): number => {
      let depth = 0;
      for (let index = open; index < list.length; index += 1) {
         depth += isPunct(list[index], "(") ? 1 : isPunct(list[index], ")") ? -1 : 0;
         if (depth === 0) {
            return index;
         }
      }
      return list.length;
   };

   // The name a typedef declares: `name` in `typedef T name;` or in `typedef T (*name)(...);`.
   const typedefName = (list: readonly Tok[]): Tok | undefined => {
      const open = findTopLevel(list, ["("]);
      if (open >= 0 && isPunct(list[open + 1], "*")) {
         return list.slice(open + 2).find((token) => token.type === "word");
      }
      let depth = 0;
      let name: Tok | undefined;
      for (const token of list) {
         if (token.type === "punct") {
            depth += "([{".includes(token.text) ? 1 : ")]}".includes(token.text) ? -1 : 0;
         } else if (token.type === "word" && depth === 0 && token.text !== "typedef") {
            name = token;
         }
      }
      return name;
   };

   // Splits a declarator list at its top-level commas: `a_t, *b_t[2]` gives two declarators.
   const splitDeclarators = (list: readonly Tok[]): Tok[][] => {
      const parts: Tok[][] = [];
      let from = 0;
      for (let comma = findTopLevel(list, [","]); comma >= 0; comma = findTopLevel(list, [","], comma + 1)) {
         parts.push(list.slice(from, comma));
         from = comma + 1;
      }
      parts.push(list.slice(from));
      return parts.filter((part) => part.length > 0);
   };

   // A type written as tokens, tidied: `unsigned long (*)(int)` and `int[4]`.
   const typeText = (list: readonly Tok[], maxLength = 40): string => {
      const value = join(list, 1000)
         .replace(/\s+([\])])/g, "$1")
         .replace(/([[(])\s+/g, "$1")
         .replace(/\)\s+\(/g, ")(")
         .replace(/\s+\[/g, "[")
         .replace(/\s*<\s*/g, "<")
         .replace(/\s+([>,])/g, "$1");
      return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
   };

   // The type that a typedef's declarators share: the tokens before the first declarator's name, without its `*`.
   const declaratorBase = (segment: readonly Tok[], name: Tok): Tok[] => {
      const open = findTopLevel(segment, ["("]);
      const base = open >= 0 && isPunct(segment[open + 1], "*") ? segment.slice(0, open) : segment.slice(0, segment.indexOf(name));
      while (isPunct(base[base.length - 1], "*") || isPunct(base[base.length - 1], "&")) {
         base.pop();
      }
      return base;
   };

   const addStatement = (start: number, end: number, scope: Scope): void => {
      const prefix = strip(start, end);
      if (prefix.length === 0) {
         return;
      }
      const endOffset = tokens[end]?.end ?? prefix[prefix.length - 1].end;
      const first = prefix[0];

      if (isWord(first, "typedef")) {
         // `typedef int a_t, *b_t;` declares each name; their details show the aliased type.
         const declarators = splitDeclarators(prefix.slice(1));
         let base: Tok[] = [];
         declarators.forEach((segment, position) => {
            const name = typedefName(segment);
            if (!name) {
               return;
            }
            if (position === 0) {
               base = declaratorBase(segment, name);
            }
            const own = segment.filter((token) => token !== name);
            push({
               name: text(name.start, name.end),
               detail: typeText(position === 0 ? own : [...base, ...own]),
               kind: "typedef",
               start: position === 0 ? first.start : segment[0].start,
               end: position === declarators.length - 1 ? endOffset : segment[segment.length - 1].end,
               selectionStart: name.start,
               selectionEnd: name.end,
            });
         });
         return;
      }
      if (isWord(first, "using") && isWord(prefix[1]) && isPunct(prefix[2], "=") && !isWord(prefix[1], "namespace")) {
         push({ name: text(prefix[1].start, prefix[1].end), detail: typeText(prefix.slice(3)), kind: "typedef", start: first.start, end: endOffset, selectionStart: prefix[1].start, selectionEnd: prefix[1].end });
         return;
      }
      if (first.type === "word" && statementKeywords.has(first.text)) {
         return;
      }
      // Forward declarations such as `struct name;`, `enum class name;` and `enum name : int;` declare
      // nothing worth listing. `enum color c;` is a variable of that type, so a further word means one.
      if (isWord(first) && typeKeywords.has(first.text) && findTopLevel(prefix, ["(", "=", "{"]) < 0) {
         const nameAt = isWord(prefix[1], "class") || isWord(prefix[1], "struct") ? 2 : 1;
         if (prefix.length === nameAt + 1 || (first.text === "enum" && isPunct(prefix[nameAt + 1], ":"))) {
            return;
         }
      }

      const parenthesis = findTopLevel(prefix, ["("]);
      const assignment = findTopLevel(prefix, ["="]);
      if (parenthesis >= 0 && (assignment < 0 || parenthesis < assignment) && addFunction(prefix, endOffset, scope)) {
         return;
      }

      // A variable or field: the name is the last word before any initializer, array size or bit width.
      // `int x, y;` declares several, which share the type of the first.
      const segments: Tok[][] = [];
      let segmentFrom = 0;
      if (!prefix.some((token) => isPunct(token, "<"))) {
         for (let comma = findTopLevel(prefix, [","]); comma >= 0; comma = findTopLevel(prefix, [","], comma + 1)) {
            segments.push(prefix.slice(segmentFrom, comma));
            segmentFrom = comma + 1;
         }
      }
      segments.push(prefix.slice(segmentFrom));

      let typeDetail = "";
      segments.forEach((segment, position) => {
         const open = findTopLevel(segment, ["("]);
         const functionPointer = open >= 0 && isPunct(segment[open + 1], "*");
         const limit = findTopLevel(segment, ["=", "[", "{", ":"]);
         const declarator = segment.slice(0, limit < 0 ? segment.length : limit);
         const name = functionPointer
            ? segment.slice(open + 2).find((token) => token.type === "word")
            : [...declarator].reverse().find((token) => token.type === "word");
         if (!name || typeKeywords.has(name.text)) {
            return;
         }
         if (position === 0) {
            if (declarator.filter((token) => token.type === "word" && token !== name).length === 0) {
               return;
            }
            typeDetail = join(functionPointer ? segment.slice(0, open) : declarator.slice(0, declarator.indexOf(name)));
         }
         push({
            name: text(name.start, name.end),
            detail: typeDetail,
            kind: scope === "class" ? "field" : "variable",
            start: position === 0 ? first.start : segment[0].start,
            end: position === segments.length - 1 ? endOffset : segment[segment.length - 1].end,
            selectionStart: name.start,
            selectionEnd: name.end,
         });
      });
   };

   const addEnumerators = (from: number, to: number): void => {
      let segmentStart = from;
      for (let index = from; index <= to; index += 1) {
         if (index === to || (isPunct(tokens[index], ",") && index > segmentStart)) {
            const segment = tokens.slice(segmentStart, index);
            const name = segment.find((token) => token.type === "word");
            if (name) {
               const assignment = segment.findIndex((token) => isPunct(token, "="));
               push({
                  name: text(name.start, name.end),
                  detail: assignment >= 0 ? `= ${text(segment[assignment + 1]?.start ?? name.end, segment[segment.length - 1].end, 30)}` : "",
                  kind: "enum-member",
                  start: name.start,
                  end: segment[segment.length - 1].end,
                  selectionStart: name.start,
                  selectionEnd: name.end,
               });
            }
            segmentStart = index + 1;
         }
      }
   };

   // Handles `... {` at scope level. Returns what the block was, so the caller knows how to continue.
   const addBlock = (start: number, open: number, close: number, scope: Scope): "container" | "type" | "function" | "other" => {
      const prefix = strip(start, open);
      const endOffset = tokens[close]?.end ?? original.length;
      if (prefix.length === 0) {
         return "function";
      }

      const namespaceAt = prefix.findIndex((token) => isWord(token, "namespace"));
      if (namespaceAt >= 0 && findTopLevel(prefix, ["("]) < 0) {
         const nameTokens = prefix.slice(namespaceAt + 1);
         const selection = nameTokens.length > 0 ? nameTokens : [prefix[namespaceAt]];
         push({
            name: nameTokens.length > 0 ? text(nameTokens[0].start, nameTokens[nameTokens.length - 1].end) : "(anonymous namespace)",
            detail: "",
            kind: "namespace",
            start: prefix[0].start,
            end: endOffset,
            selectionStart: selection[0].start,
            selectionEnd: selection[selection.length - 1].end,
         });
         parseScope(open + 1, close, "global");
         return "container";
      }
      if (isWord(prefix[0], "extern") && prefix.length === 2 && prefix[1].type === "string") {
         parseScope(open + 1, close, scope);
         return "container";
      }

      const keywordAt = prefix.findIndex((token) => isWord(token) && typeKeywords.has(token.text));
      if (keywordAt >= 0 && findTopLevel(prefix, ["("]) < 0) {
         const keyword = prefix[keywordAt].text;
         const head = prefix.slice(keywordAt + 1);
         const baseAt = findTopLevel(head, [":"]);
         const nameToken = [...(baseAt < 0 ? head : head.slice(0, baseAt))].reverse().find((token) => token.type === "word" && token.text !== "final" && token.text !== "class" && token.text !== "struct");
         const kind: CSymbolKind = keyword === "enum" ? "enum" : keyword === "union" ? "union" : keyword === "struct" ? "struct" : "class";
         // An enum's underlying type, as in `enum class E : unsigned char`, is its detail.
         const underlying = kind === "enum" && baseAt >= 0 ? typeText(head.slice(baseAt + 1)) : "";
         lastType = push({
            name: nameToken ? text(nameToken.start, nameToken.end) : `(anonymous ${keyword})`,
            detail: underlying ? `: ${underlying}` : "",
            kind,
            start: prefix[0].start,
            end: endOffset,
            selectionStart: (nameToken ?? prefix[keywordAt]).start,
            selectionEnd: (nameToken ?? prefix[keywordAt]).end,
         });
         if (kind === "enum") {
            addEnumerators(open + 1, close);
         } else {
            parseScope(open + 1, close, "class");
         }
         return "type";
      }

      if (findTopLevel(prefix, ["("]) >= 0 && addFunction(prefix, endOffset, scope)) {
         return "function";
      }

      // `{{ prototype }} { ... }`: the whole function head is a Jinja expression.
      const head = prefix[prefix.length - 1];
      if (isPlaceholder(head) && findTopLevel(prefix, ["=", "("]) < 0) {
         push({
            name: text(head.start, head.end),
            detail: join(prefix.slice(0, -1)),
            kind: scope === "class" ? "method" : "function",
            start: prefix[0].start,
            end: endOffset,
            selectionStart: head.start,
            selectionEnd: head.end,
         });
         return "function";
      }
      return "other";
   };

   // Every preprocessor directive, wherever it is, including inside function bodies. Conditionals are
   // paired with their `#endif` here, across brace scopes, since `#ifdef` often wraps half of a block.
   const addDirectives = (): void => {
      const open: Array<{ root: CSymbol; branch: CSymbol }> = [];
      for (const token of tokens) {
         if (token.type !== "directive") {
            continue;
         }
         const keyword = /^#\s*(\w*)/.exec(token.text)?.[1] ?? "";
         if (keyword === "define") {
            addMacro(token);
            continue;
         }

         const cut = commentStart(token.text);
         const line = original.slice(token.start, token.start + cut).replace(/\\\r?\n/g, " ").replace(/\s+/g, " ").trim();
         const argument = line.replace(/^#\s*\w*\s*/, "");
         const label = `#${keyword}${argument ? ` ${argument}` : ""}`;
         const symbol: CSymbol = {
            name: label.length > 60 ? `${label.slice(0, 59)}…` : label,
            detail: "",
            kind: "directive",
            start: token.start,
            end: token.end,
            selectionStart: token.start,
            selectionEnd: token.start + original.slice(token.start, token.start + cut).trimEnd().length,
         };

         if (conditionalHeads.has(keyword)) {
            symbol.kind = "conditional";
            symbol.end = original.length;
            push(symbol);
            open.push({ root: symbol, branch: symbol });
         } else if (conditionalBranches.has(keyword)) {
            const top = open[open.length - 1];
            if (top) {
               symbol.kind = "conditional";
               symbol.end = original.length;
               top.branch.end = top.branch === top.root ? top.branch.end : token.start;
               top.branch = symbol;
               push(symbol);
            }
         } else if (keyword === "endif") {
            const top = open.pop();
            if (top) {
               top.root.end = token.end;
               if (top.branch !== top.root) {
                  top.branch.end = token.start;
               }
            }
         } else if (keyword === "include" || keyword === "include_next" || keyword === "import") {
            symbol.kind = "include";
            push(symbol);
         } else if (keyword) {
            push(symbol);
         }
      }
   };

   function parseScope(from: number, to: number, scope: Scope): void {
      let index = from;
      let start = from;
      while (index < to) {
         const token = tokens[index];
         if (token.type === "directive") {
            index += 1;
            start = index;
         } else if (isPunct(token, ";")) {
            addStatement(start, index, scope);
            index += 1;
            start = index;
         } else if (isPunct(token, "}")) {
            index += 1;
            start = index;
         } else if (isPunct(token, ":") && index === start + 1 && isWord(tokens[start]) && accessSpecifiers.has(tokens[start].text)) {
            index += 1;
            start = index;
         } else if (isPunct(token, "{")) {
            const close = Math.min(closeOf.get(index) ?? to, to);
            const kind = addBlock(start, index, close, scope);
            if (kind === "type") {
               index = finishType(start, index, close, to);
               start = index;
            } else {
               index = close + 1;
               if (kind !== "other") {
                  start = index;
               }
            }
         } else {
            index += 1;
         }
      }
   }

   // After `}` of a struct, union, class or enum comes an optional declarator list up to ";".
   // For a typedef, the declared name replaces the tag as the symbol's name.
   function finishType(start: number, open: number, close: number, to: number): number {
      let end = close + 1;
      while (end < to && !isPunct(tokens[end], ";") && !isPunct(tokens[end], "{") && !isPunct(tokens[end], "}") && tokens[end].type !== "directive") {
         end += 1;
      }

      const symbol = symbols[lastType];
      const hasTypedef = tokens.slice(start, open).some((token) => isWord(token, "typedef"));
      const declarators = hasTypedef ? splitDeclarators(tokens.slice(close + 1, end)) : [];
      const name = declarators.length > 0 ? typedefName(declarators[0]) : undefined;
      let typeEnd = isPunct(tokens[end], ";") ? tokens[end].end : undefined;
      if (name) {
         const tag = symbol.name.startsWith("(anonymous") ? "" : symbol.name;
         const tagged = `${symbol.kind}${tag ? ` ${tag}` : ""}`;
         symbol.detail = `typedef ${tagged}`;
         symbol.name = text(name.start, name.end);
         symbol.selectionStart = name.start;
         symbol.selectionEnd = name.end;

         // `typedef struct node {...} node_t, *node_p;` also declares node_p, which is listed after the type, not inside it.
         if (declarators.length > 1) {
            typeEnd = declarators[0][declarators[0].length - 1].end;
            for (const segment of declarators.slice(1)) {
               const extra = typedefName(segment);
               if (extra) {
                  const index = segment.indexOf(extra);
                  const stars = segment.slice(0, index).filter((token) => isPunct(token, "*")).length;
                  push({
                     name: text(extra.start, extra.end),
                     detail: `${tag ? tagged : symbol.name}${stars > 0 ? ` ${"*".repeat(stars)}` : ""}${typeText(segment.slice(index + 1))}`,
                     kind: "typedef",
                     start: segment[0].start,
                     end: segment[segment.length - 1].end,
                     selectionStart: extra.start,
                     selectionEnd: extra.end,
                  });
               }
            }
         }
      }
      if (typeEnd !== undefined) {
         symbol.end = typeEnd;
      }
      if (isPunct(tokens[end], ";")) {
         end += 1;
      }
      return end;
   }

   addDirectives();
   parseScope(0, tokens.length, "global");
   return symbols.sort((left, right) => left.start - right.start);
}

// Where a trailing comment starts in a directive, or its length when there is none. Quotes are respected.
function commentStart(directive: string): number {
   let quote = "";
   for (let index = 0; index < directive.length; index += 1) {
      const character = directive[index];
      if (quote) {
         index += character === "\\" ? 1 : 0;
         quote = character === quote ? "" : quote;
      } else if (character === '"' || character === "'") {
         quote = character;
      } else if (character === "/" && (directive[index + 1] === "/" || directive[index + 1] === "*")) {
         return index;
      }
   }
   return directive.length;
}

function tokenize(text: string): Tok[] {
   const tokens: Tok[] = [];
   const length = text.length;
   let index = 0;
   let atLineStart = true;

   while (index < length) {
      const character = text[index];
      if (character === "\n") {
         atLineStart = true;
         index += 1;
      } else if (text.charCodeAt(index) <= 32) {
         index += 1;
      } else if (character === "/" && text[index + 1] === "/") {
         while (index < length && text[index] !== "\n") {
            index += 1;
         }
      } else if (character === "/" && text[index + 1] === "*") {
         const end = text.indexOf("*/", index + 2);
         index = end < 0 ? length : end + 2;
      } else if (character === "#" && atLineStart) {
         let end = index;
         while (end < length && !(text[end] === "\n" && !/\\\r?$/.test(text.slice(Math.max(0, end - 2), end)))) {
            end += 1;
         }
         tokens.push({ type: "directive", text: text.slice(index, end), start: index, end });
         index = end;
      } else {
         atLineStart = false;
         if (character === '"' || character === "'") {
            let end = index + 1;
            while (end < length && text[end] !== character && text[end] !== "\n") {
               end += text[end] === "\\" ? 2 : 1;
            }
            end = Math.min(length, text[end] === character ? end + 1 : end);
            tokens.push({ type: "string", text: text.slice(index, end), start: index, end });
            index = end;
            continue;
         }

         const word = /^[A-Za-z_$][\w$]*/.exec(text.slice(index, index + 256))?.[0];
         const number = word ? undefined : /^\d[\w.']*/.exec(text.slice(index, index + 64))?.[0];
         if (word || number) {
            const value = (word ?? number)!;
            tokens.push({ type: word ? "word" : "number", text: value, start: index, end: index + value.length });
            index += value.length;
         } else if (character === ":" && text[index + 1] === ":") {
            tokens.push({ type: "punct", text: "::", start: index, end: index + 2 });
            index += 2;
         } else {
            tokens.push({ type: "punct", text: character, start: index, end: index + 1 });
            index += 1;
         }
      }
   }
   return tokens;
}

// Maps the index of each "{" to the index of its "}", or to the end of the tokens when it is never closed.
function matchBraces(tokens: readonly Tok[]): Map<number, number> {
   const closeOf = new Map<number, number>();
   const open: number[] = [];
   tokens.forEach((token, index) => {
      if (token.type !== "punct") {
         return;
      }
      if (token.text === "{") {
         open.push(index);
      } else if (token.text === "}" && open.length > 0) {
         closeOf.set(open.pop()!, index);
      }
   });
   for (const index of open) {
      closeOf.set(index, tokens.length);
   }
   return closeOf;
}
