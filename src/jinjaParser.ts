import { getStandardFilterNames } from "./explanations";
import { FilterArgument, checkFilterArguments, hasFilterSignature } from "./filterSignatures";
import { findRenderTarget, renderTargets } from "./renderTarget";

export type ProblemSeverity = "error" | "warning";

/** A problem found in a template, positioned by document offsets. */
export interface Problem {
   start: number;
   end: number;
   message: string;
   severity: ProblemSeverity;
   /** Stable identifier such as `jinja.syntax` or `jinja.unused-variable`. */
   code: string;
   /** True when the code is unneeded, so the editor can fade it. */
   unnecessary?: boolean;
}

export type DefinitionKind = "set" | "for" | "macro" | "param" | "with" | "import";

/** A name introduced by a statement. Names without a scope are visible template-wide. */
export interface Definition {
   name: string;
   kind: DefinitionKind;
   start: number;
   end: number;
   scope?: { start: number; end: number };
}

/** A read of a variable name. */
export interface Usage {
   name: string;
   start: number;
   end: number;
}

/** A literal template path used by `extends`, `include`, `import` or `from`. */
export interface TemplateReference {
   path: string;
   kind: "extends" | "include" | "import" | "from";
   start: number;
   end: number;
   ignoreMissing: boolean;
}

export type OutlineKind =
   | "macro"
   | "block"
   | "set"
   | "for"
   | "if"
   | "branch"
   | "with"
   | "call"
   | "filter"
   | "autoescape"
   | "trans"
   | "import"
   | "include"
   | "extends";

/**
 * A statement shown in the outline. Block statements span from their opening tag to
 * their closing tag, so nesting follows from the ranges.
 */
export interface OutlineNode {
   kind: OutlineKind;
   /** Label shown in the outline, such as `kv(key, value)` for a macro or `for item in items`. */
   name: string;
   /** Short secondary text, such as the template path of an import. */
   detail: string;
   start: number;
   end: number;
   /** The part of the statement to select when the node is chosen, usually its name. */
   selectionStart: number;
   selectionEnd: number;
}

/** Everything the analysis learned about one template. */
export interface ParsedTemplate {
   problems: Problem[];
   definitions: Definition[];
   usages: Usage[];
   /** Attribute names read anywhere, such as `prj_list` in `glb.prj_list`. */
   members: string[];
   references: TemplateReference[];
   /** Outline entries in document order: macros, blocks, variables, imports and control flow. */
   outline: OutlineNode[];
}

interface Token {
   type: "name" | "string" | "number" | "op";
   value: string;
   start: number;
   end: number;
}

interface Tag {
   kind: "statement" | "expression" | "comment";
   start: number;
   end: number;
   bodyStart: number;
   bodyEnd: number;
   closed: boolean;
}

interface Block {
   keyword: string;
   start: number;
   name?: string;
   defs: Definition[];
   elseSeen: boolean;
   node?: OutlineNode;
   /** The latest `elif` or `else` node of an `if` or `for` block. */
   branch?: OutlineNode;
}

type OutlineLabel = Pick<OutlineNode, "kind" | "name" | "detail" | "selectionStart" | "selectionEnd">;

interface Context {
   text: string;
   lineStarts: number[];
   problems: Problem[];
   definitions: Definition[];
   usages: Usage[];
   members: Set<string>;
   references: TemplateReference[];
   outline: OutlineNode[];
   blocks: Block[];
   blockNames: Set<string>;
   rawOpen: boolean;
   customFilters: ReadonlySet<string>;
}

const openers = new Set(["if", "for", "set", "macro", "call", "filter", "block", "with", "autoescape", "trans"]);
const closers = new Map<string, string>(
   [...openers].map((keyword) => [`end${keyword}`, keyword]),
);
const statements = new Set([
   ...openers,
   ...closers.keys(),
   "elif",
   "else",
   "break",
   "continue",
   "extends",
   "include",
   "import",
   "from",
   "do",
   "pluralize",
   "raw",
   "endraw",
]);
const operatorKeywords = new Set(["and", "or", "not", "in", "is", "if", "else"]);
const nonVariables = new Set([...operatorKeywords, "true", "false", "none", "True", "False", "None"]);
const closingOf: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/**
 * Analyzes the Jinja syntax of a template.
 *
 * Reports, as problems: unclosed tags and raw blocks; unknown statements; block
 * statements that are unclosed, unexpected or closed out of order; statements
 * missing required parts (`for` without `in`, `import` without `as`, and so on);
 * unbalanced brackets, unterminated strings and unexpected characters; missing
 * operators between values; empty expressions; a `|` or `.` without a name; and
 * standard filters called with the wrong number of arguments, with keyword
 * arguments they do not have, or with literal arguments of the wrong type or value
 * (see {@link checkFilterArguments}), and filters spelled almost like a standard
 * filter. Filters that are not standard are never reported, since the rendering
 * application supplies them.
 *
 * The result also lists the variables each statement defines and reads, the
 * attribute names read, and the literal template references, which
 * {@link findUnusedVariables} and the template graph build on.
 *
 * @param text Full template text.
 * @param customFilters Names of custom filters that must not be reported as misspelled.
 */
export function parseTemplate(text: string, customFilters: ReadonlySet<string> = new Set()): ParsedTemplate {
   const context: Context = {
      text,
      lineStarts: getLineStarts(text),
      problems: [],
      definitions: [],
      usages: [],
      members: new Set(),
      references: [],
      outline: [],
      blocks: [],
      blockNames: new Set(),
      rawOpen: false,
      customFilters,
   };

   for (const tag of scanTags(text, context.problems)) {
      if (tag.kind === "comment" || !tag.closed) {
         continue;
      }

      const before = context.problems.length;
      const tokens = tokenize(text, tag.bodyStart, tag.bodyEnd, context.problems);
      const hasTokenProblems = context.problems.length > before;
      const afterTokens = context.problems.length;

      if (tag.kind === "expression") {
         if (tokens.length === 0) {
            if (!hasTokenProblems) {
               report(context, tag.start, tag.end, "Empty expression: expected a value between '{{' and '}}'.");
            }
         } else {
            analyzeExpression(tokens, context);
         }
      } else {
         parseStatement(tag, tokens, context);
      }

      // Characters that could not be tokenized make the rest of the tag unreliable.
      if (hasTokenProblems) {
         context.problems.length = afterTokens;
      }
   }

   for (const block of context.blocks) {
      report(context, block.start, block.start + 2, `'${block.keyword}' block is never closed: expected 'end${block.keyword}'.`);
   }

   // A declared name that resolves to `text` without being `text` itself is not a supported target.
   const target = findRenderTarget(text);
   if (target.declared !== undefined && target.start !== undefined && target.end !== undefined && target.target === "text" && target.declared.toLowerCase() !== "text") {
      report(
         context,
         target.start,
         target.end,
         `Unsupported render target '${target.declared}'. Supported targets: ${renderTargets.join(", ")}. The template is treated as '${target.target}'.`,
         "warning",
         "jinja.render-target",
      );
   }

   return {
      problems: context.problems,
      definitions: context.definitions,
      usages: context.usages,
      members: [...context.members],
      references: context.references,
      outline: context.outline,
   };
}

/**
 * Replaces Jinja syntax with filler so the rest of the text can be read as the render
 * target language, such as JSON or HTML.
 *
 * The result has exactly the same length and line breaks as the input, so any position
 * in the masked text is also the position in the original. Statements and comments
 * become spaces. A closed expression becomes a placeholder value: by default `null`
 * padded with spaces when it fits on one line, which is valid in JSON and YAML and plain
 * text elsewhere, or with `"word"` a single run of underscores that a tolerant parser
 * reads as one value covering the whole expression. Content of `raw` blocks is kept.
 *
 * @param text Full template text.
 * @param expressions How to fill expressions: `"null"` (default) or `"word"`.
 */
export function maskJinja(text: string, expressions: "null" | "word" = "null"): string {
   const characters = text.split("");
   for (const tag of scanTags(text, [])) {
      const isSingleLineExpression = tag.kind === "expression" && tag.closed && tag.end - tag.start >= 4 && !/[\r\n]/.test(text.slice(tag.start, tag.end));
      const isExpression = tag.kind === "expression" && tag.closed;
      const filler = expressions === "word" && isExpression ? "_" : isSingleLineExpression ? "null" : "";
      for (let index = tag.start; index < tag.end; index += 1) {
         if (characters[index] !== "\n" && characters[index] !== "\r") {
            characters[index] = (filler === "_" ? "_" : filler[index - tag.start]) ?? " ";
         }
      }
   }
   return characters.join("");
}

function report(
   context: Context,
   start: number,
   end: number,
   message: string,
   severity: ProblemSeverity = "error",
   code = "jinja.syntax",
): void {
   context.problems.push({ start, end, message, severity, code });
}

function scanTags(text: string, problems: Problem[]): Tag[] {
   const tags: Tag[] = [];
   const opener = /\{[{%#]/g;
   let match: RegExpExecArray | null;

   while ((match = opener.exec(text)) !== null) {
      const open = match[0];
      const kind = open === "{{" ? "expression" : open === "{%" ? "statement" : "comment";
      const start = match.index;

      const hasMarker = text[start + 2] === "-" || (kind === "statement" && text[start + 2] === "+");
      const bodyStart = start + 2 + (hasMarker ? 1 : 0);
      const closer = kind === "expression" ? "}}" : kind === "statement" ? "%}" : "#}";
      const closeAt = kind === "comment" ? text.indexOf(closer, bodyStart) : findCloser(text, bodyStart, closer, true);

      if (closeAt < 0) {
         problems.push({
            start,
            end: start + 2,
            message: `Unclosed '${open}': expected '${closer}'.`,
            severity: "error",
            code: "jinja.syntax",
         });
         tags.push({ kind, start, end: text.length, bodyStart, bodyEnd: text.length, closed: false });
         break;
      }

      const hasEndMarker = closeAt > bodyStart && (text[closeAt - 1] === "-" || (kind === "statement" && text[closeAt - 1] === "+"));
      const tag: Tag = {
         kind,
         start,
         end: closeAt + 2,
         bodyStart,
         bodyEnd: closeAt - (hasEndMarker ? 1 : 0),
         closed: true,
      };
      tags.push(tag);
      opener.lastIndex = tag.end;

      // Nothing between {% raw %} and {% endraw %} is Jinja.
      if (kind === "statement" && /^\s*raw\s*$/.test(text.slice(tag.bodyStart, tag.bodyEnd))) {
         const endRaw = /\{%[-+]?\s*endraw\s*[-+]?%\}/g;
         endRaw.lastIndex = tag.end;
         const found = endRaw.exec(text);
         if (!found) {
            problems.push({
               start: tag.start,
               end: tag.end,
               message: "'raw' block is never closed: expected 'endraw'.",
               severity: "error",
               code: "jinja.syntax",
            });
            break;
         }
         opener.lastIndex = found.index;
      }
   }
   return tags;
}

function findCloser(text: string, from: number, closer: string, stringAware: boolean): number {
   for (let index = from; index < text.length; index += 1) {
      const character = text[index];
      if (stringAware && (character === '"' || character === "'")) {
         const end = findStringEnd(text, index);
         if (end > 0) {
            index = end - 1;
            continue;
         }
      }
      if (text.startsWith(closer, index)) {
         return index;
      }
   }
   return -1;
}

function findStringEnd(text: string, start: number): number {
   const quote = text[start];
   for (let index = start + 1; index < text.length; index += 1) {
      if (text[index] === "\\") {
         index += 1;
      } else if (text[index] === quote) {
         return index + 1;
      }
   }
   return -1;
}

function tokenize(text: string, start: number, end: number, problems: Problem[]): Token[] {
   const body = text.slice(start, end);
   const pattern = /([\p{L}_][\p{L}\p{N}_]*)|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(\*\*|\/\/|==|!=|<=|>=|[-+*/%~=<>|.,:()[\]{}])/uy;
   const tokens: Token[] = [];
   let index = 0;

   while (index < body.length) {
      const character = body[index];
      if (/\s/.test(character)) {
         index += 1;
         continue;
      }
      if (character === '"' || character === "'") {
         const stringEnd = findStringEnd(body, index);
         if (stringEnd < 0) {
            problems.push({
               start: start + index,
               end,
               message: "Unterminated string literal.",
               severity: "error",
               code: "jinja.syntax",
            });
            break;
         }
         tokens.push({ type: "string", value: body.slice(index + 1, stringEnd - 1), start: start + index, end: start + stringEnd });
         index = stringEnd;
         continue;
      }

      pattern.lastIndex = index;
      const match = pattern.exec(body);
      if (!match) {
         const previous = problems[problems.length - 1];
         if (previous?.message === `Unexpected character '${character}'.` && previous.end === start + index) {
            previous.end += 1;
         } else {
            problems.push({
               start: start + index,
               end: start + index + 1,
               message: `Unexpected character '${character}'.`,
               severity: "error",
               code: "jinja.syntax",
            });
         }
         index += 1;
         continue;
      }
      const type = match[1] ? "name" : match[2] ? "number" : "op";
      tokens.push({ type, value: match[0], start: start + index, end: start + index + match[0].length });
      index += match[0].length;
   }
   return tokens;
}

function isOp(token: Token | undefined, value: string): boolean {
   return token?.type === "op" && token.value === value;
}

function isName(token: Token | undefined, value?: string): boolean {
   return token?.type === "name" && (value === undefined || token.value === value);
}

function splitTopLevel(tokens: readonly Token[]): Token[][] {
   const parts: Token[][] = [[]];
   let depth = 0;
   for (const token of tokens) {
      if (token.type === "op" && "([{".includes(token.value)) {
         depth += 1;
      } else if (token.type === "op" && ")]}".includes(token.value)) {
         depth -= 1;
      }
      if (depth === 0 && isOp(token, ",")) {
         parts.push([]);
      } else {
         parts[parts.length - 1].push(token);
      }
   }
   return parts.filter((part, index) => part.length > 0 || index < parts.length - 1);
}

function findTopLevel(tokens: readonly Token[], predicate: (token: Token) => boolean): number {
   let depth = 0;
   for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (depth === 0 && predicate(token)) {
         return index;
      }
      if (token.type === "op" && "([{".includes(token.value)) {
         depth += 1;
      } else if (token.type === "op" && ")]}".includes(token.value)) {
         depth -= 1;
      }
   }
   return -1;
}

/** Reads variable usages, attribute names and filters from an expression and checks its syntax. */
function analyzeExpression(tokens: readonly Token[], context: Context, allowAssignment = false): void {
   const brackets: Token[] = [];

   for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      const previous = tokens[index - 1];
      const next = tokens[index + 1];

      if (token.type === "op") {
         if ("([{".includes(token.value)) {
            brackets.push(token);
         } else if (")]}".includes(token.value)) {
            const open = brackets.pop();
            if (!open || closingOf[open.value] !== token.value) {
               report(context, token.start, token.end, `Unmatched '${token.value}'.`);
            }
         } else if (token.value === "|" && !isName(next)) {
            report(context, token.start, token.end, "Expected a filter name after '|'.");
         } else if (token.value === "." && !(isName(next) || next?.type === "number")) {
            report(context, token.start, token.end, "Expected an attribute name after '.'.");
         } else if (token.value === "=" && !allowAssignment && !isKeywordArgument(tokens, index, brackets)) {
            report(context, token.start, token.end, "Unexpected '='. Use '==' to compare values.");
         }
         continue;
      }
      if (token.type !== "name") {
         continue;
      }

      if (isOp(previous, ".")) {
         context.members.add(token.value);
         continue;
      }
      if (isOp(previous, "|")) {
         index = analyzeFilter(tokens, index, context);
         continue;
      }
      if (nonVariables.has(token.value) || isTestName(tokens, index)) {
         continue;
      }
      if (isOp(next, "=") && isOp(brackets[brackets.length - 1], "(") && (isOp(previous, "(") || isOp(previous, ","))) {
         continue;
      }

      context.usages.push({ name: token.value, start: token.start, end: token.end });
   }

   for (const open of brackets) {
      report(context, open.start, open.end, `Unclosed '${open.value}'.`);
   }
   checkOperands(tokens, context);
}

function isKeywordArgument(tokens: readonly Token[], index: number, brackets: readonly Token[]): boolean {
   return (
      isOp(brackets[brackets.length - 1], "(") &&
      isName(tokens[index - 1]) &&
      (isOp(tokens[index - 2], "(") || isOp(tokens[index - 2], ","))
   );
}

function isTestName(tokens: readonly Token[], index: number): boolean {
   const previous = tokens[index - 1];
   return isName(previous, "is") || (isName(previous, "not") && isName(tokens[index - 2], "is"));
}

/** Handles the filter whose name starts at `index`; returns the index of its last name token. */
function analyzeFilter(tokens: readonly Token[], index: number, context: Context): number {
   let last = index;
   let name = tokens[index].value;
   while (isOp(tokens[last + 1], ".") && isName(tokens[last + 2])) {
      name += `.${tokens[last + 2].value}`;
      last += 2;
   }

   const args: FilterArgument[] = [];
   if (isOp(tokens[last + 1], "(")) {
      const close = findMatchingParenthesis(tokens, last + 1);
      const inner = tokens.slice(last + 2, close < 0 ? tokens.length : close);
      for (const argument of splitTopLevel(inner)) {
         if (argument.length === 0) {
            continue;
         }
         const star = isOp(argument[0], "*") || isOp(argument[0], "**");
         const keyword = isName(argument[0]) && isOp(argument[1], "=");
         args.push({ name: keyword ? argument[0] : undefined, value: argument.slice(keyword ? 2 : 0), star });
      }
   }

   checkFilter(context, name, tokens[index].start, tokens[last].end, args);
   return last;
}

function findMatchingParenthesis(tokens: readonly Token[], open: number): number {
   let depth = 0;
   for (let index = open; index < tokens.length; index += 1) {
      if (isOp(tokens[index], "(")) {
         depth += 1;
      } else if (isOp(tokens[index], ")")) {
         depth -= 1;
         if (depth === 0) {
            return index;
         }
      }
   }
   return -1;
}

let standardFilters: Set<string> | undefined;

function checkFilter(context: Context, name: string, start: number, end: number, args: readonly FilterArgument[]): void {
   standardFilters ??= new Set(getStandardFilterNames());

   // Filters such as `d` and `wordwrap` are standard Jinja filters without hover documentation here.
   if (!standardFilters.has(name) && !hasFilterSignature(name)) {
      const suggestion = name.includes(".") || context.customFilters.has(name) ? undefined : findNearFilter(name);
      if (suggestion) {
         report(context, start, end, `Unknown filter '${name}'. Did you mean '${suggestion}'?`, "warning", "jinja.unknown-filter");
      }
      return;
   }
   if (args.some((argument) => argument.star)) {
      return;
   }

   // `map` applies another filter, named by its first argument, or reads an attribute of each item.
   if (name === "map") {
      if (args.length === 0) {
         report(context, start, end, "Filter 'map' needs a filter name or an 'attribute' argument.", "error", "jinja.filter-arguments");
      }
      return;
   }

   for (const issue of checkFilterArguments(name, start, end, args)) {
      report(context, issue.start, issue.end, issue.message, issue.severity, issue.code);
   }
}

// Suggests a standard filter one edit away from a name of at least four characters.
function findNearFilter(name: string): string | undefined {
   if (name.length < 4) {
      return undefined;
   }
   return [...standardFilters!].find((candidate) => candidate.length >= 4 && isOneEditAway(name, candidate));
}

function isOneEditAway(left: string, right: string): boolean {
   if (Math.abs(left.length - right.length) > 1) {
      return false;
   }
   let index = 0;
   while (index < left.length && index < right.length && left[index] === right[index]) {
      index += 1;
   }
   if (left.length === right.length) {
      return left.slice(index + 1) === right.slice(index + 1);
   }
   const [shorter, longer] = left.length < right.length ? [left, right] : [right, left];
   return shorter.slice(index) === longer.slice(index + 1);
}

// Two values in a row, such as `a b`, are missing an operator.
function checkOperands(tokens: readonly Token[], context: Context): void {
   const testNames = new Set<number>();
   tokens.forEach((token, index) => {
      if (isName(token, "is")) {
         testNames.add(isName(tokens[index + 1], "not") ? index + 2 : index + 1);
      }
   });

   for (let index = 1; index < tokens.length; index += 1) {
      const left = tokens[index - 1];
      const right = tokens[index];
      const leftEnds =
         left.type === "string" ||
         left.type === "number" ||
         (left.type === "name" && !operatorKeywords.has(left.value)) ||
         (left.type === "op" && ")]}".includes(left.value));
      const rightStarts =
         right.type === "string" || right.type === "number" || (right.type === "name" && !operatorKeywords.has(right.value));
      const concatenatedStrings = left.type === "string" && right.type === "string";

      if (leftEnds && rightStarts && !concatenatedStrings && !testNames.has(index - 1)) {
         report(context, right.start, right.end, `Unexpected '${right.value}': a value is not preceded by an operator or comma.`);
         return;
      }
   }
}

function parseStatement(tag: Tag, tokens: Token[], context: Context): void {
   const keywordToken = tokens[0];
   if (!isName(keywordToken)) {
      report(context, tag.start, tag.end, keywordToken ? "A statement must begin with a keyword." : "Empty statement: expected a keyword after '{%'.");
      return;
   }

   const keyword = keywordToken.value;
   const rest = tokens.slice(1);
   if (!statements.has(keyword)) {
      report(context, keywordToken.start, keywordToken.end, `Unknown Jinja statement '${keyword}'.`);
      return;
   }

   const noExtraTokens = (): void => {
      if (rest.length > 0) {
         report(context, rest[0].start, rest[rest.length - 1].end, `Unexpected '${rest[0].value}' after '${keyword}'.`);
      }
   };
   const requireExpression = (): boolean => {
      if (rest.length === 0) {
         report(context, keywordToken.start, keywordToken.end, `'${keyword}' needs an expression.`);
         return false;
      }
      return true;
   };

   if (closers.has(keyword)) {
      closeBlock(keyword, keywordToken, rest, tag, context);
      return;
   }

   switch (keyword) {
      case "if":
      case "elif":
         if (keyword === "elif") {
            branch(keywordToken, rest, tag, context, ["if"]);
         }
         if (requireExpression()) {
            analyzeExpression(rest, context);
         }
         if (keyword === "if") {
            openBlock(context, "if", tag, [], undefined, keywordLabel(context, "if", keywordToken, rest));
         }
         break;
      case "else":
         branch(keywordToken, rest, tag, context, ["if", "for"]);
         noExtraTokens();
         break;
      case "for":
         parseFor(tag, keywordToken, rest, context);
         break;
      case "set":
         parseSet(tag, keywordToken, rest, context);
         break;
      case "macro":
         parseMacro(tag, keywordToken, rest, context);
         break;
      case "call":
         parseCall(tag, keywordToken, rest, context);
         break;
      case "filter":
         if (requireExpression()) {
            // `{% filter upper|trim %}` takes a filter chain, so analyze it as if a pipe preceded it.
            const pipe: Token = { type: "op", value: "|", start: keywordToken.end, end: keywordToken.end };
            analyzeExpression([pipe, ...rest], context);
         }
         openBlock(context, "filter", tag, [], undefined, keywordLabel(context, "filter", keywordToken, rest));
         break;
      case "block":
         parseBlock(tag, keywordToken, rest, context);
         break;
      case "with":
         parseWith(tag, keywordToken, rest, context);
         break;
      case "autoescape":
         if (requireExpression()) {
            analyzeExpression(rest, context);
         }
         openBlock(context, "autoescape", tag, [], undefined, keywordLabel(context, "autoescape", keywordToken, rest));
         break;
      case "trans":
         parseTrans(tag, keywordToken, rest, context);
         break;
      case "pluralize":
         if (!context.blocks.some((block) => block.keyword === "trans")) {
            report(context, keywordToken.start, keywordToken.end, "'pluralize' can only be used inside a 'trans' block.");
         }
         analyzeExpression(rest, context);
         break;
      case "break":
      case "continue":
         if (!context.blocks.some((block) => block.keyword === "for")) {
            report(context, keywordToken.start, keywordToken.end, `'${keyword}' can only be used inside a 'for' loop.`);
         }
         noExtraTokens();
         break;
      case "do":
         if (requireExpression()) {
            analyzeExpression(rest, context);
         }
         break;
      case "raw":
         context.rawOpen = true;
         break;
      case "endraw":
         if (!context.rawOpen) {
            report(context, keywordToken.start, keywordToken.end, "Unexpected 'endraw': there is no open 'raw' block.");
         }
         context.rawOpen = false;
         break;
      default:
         parseTemplateStatement(tag, keyword, keywordToken, rest, context);
   }
}

function openBlock(
   context: Context,
   keyword: string,
   tag: Tag,
   defs: Definition[] = [],
   name?: string,
   label?: OutlineLabel,
): void {
   // A block runs to the end of the text until its closing tag is found.
   const node = label ? addNode(context, label, tag.start, context.text.length) : undefined;
   context.blocks.push({ keyword, start: tag.start, name, defs, elseSeen: false, node });
}

function addNode(context: Context, label: OutlineLabel, start: number, end: number): OutlineNode {
   const node: OutlineNode = { ...label, start, end };
   context.outline.push(node);
   return node;
}

// Label for a statement shown as its keyword followed by a shortened copy of its expression.
function keywordLabel(context: Context, kind: OutlineKind, keywordToken: Token, rest: readonly Token[]): OutlineLabel {
   return {
      kind,
      name: [keywordToken.value, excerpt(context, rest)].filter(Boolean).join(" "),
      detail: "",
      selectionStart: keywordToken.start,
      selectionEnd: keywordToken.end,
   };
}

// Single-line, shortened source text of a statement's tokens for outline labels.
function excerpt(context: Context, tokens: readonly Token[], maxLength = 60): string {
   if (tokens.length === 0) {
      return "";
   }
   const text = context.text.slice(tokens[0].start, tokens[tokens.length - 1].end).replace(/\s+/g, " ");
   return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function branch(keywordToken: Token, rest: Token[], tag: Tag, context: Context, parents: string[]): void {
   const top = context.blocks[context.blocks.length - 1];
   if (!top || !parents.includes(top.keyword)) {
      report(context, keywordToken.start, keywordToken.end, `'${keywordToken.value}' can only be used inside ${parents.map((parent) => `'${parent}'`).join(" or ")}.`);
      return;
   }
   if (top.elseSeen) {
      report(context, keywordToken.start, keywordToken.end, `'${keywordToken.value}' cannot follow 'else' in the same '${top.keyword}' block.`);
   }
   top.elseSeen = top.elseSeen || keywordToken.value === "else";

   // Each branch runs until the next branch or the end of the block.
   if (top.branch) {
      top.branch.end = tag.start;
   }
   top.branch = addNode(
      context,
      {
         kind: "branch",
         name: [keywordToken.value, excerpt(context, rest)].filter(Boolean).join(" "),
         detail: "",
         selectionStart: keywordToken.start,
         selectionEnd: keywordToken.end,
      },
      tag.start,
      context.text.length,
   );
}

function closeBlock(keyword: string, keywordToken: Token, rest: Token[], tag: Tag, context: Context): void {
   const opening = closers.get(keyword)!;
   const index = findLastBlock(context, opening);
   if (index < 0) {
      report(context, keywordToken.start, keywordToken.end, `Unexpected '${keyword}': there is no open '${opening}' block.`);
      return;
   }

   const top = context.blocks[context.blocks.length - 1];
   if (index !== context.blocks.length - 1) {
      report(
         context,
         keywordToken.start,
         keywordToken.end,
         `Unexpected '${keyword}': the '${top.keyword}' block on line ${lineOf(context, top.start)} must be closed first.`,
      );
   }

   const block = context.blocks[index];
   for (const closed of context.blocks.splice(index)) {
      for (const definition of closed.defs) {
         definition.scope = { start: definition.scope?.start ?? tag.start, end: tag.start };
      }
      // The matched block ends with its closing tag; blocks left open inside it end before that tag.
      if (closed.branch) {
         closed.branch.end = tag.start;
      }
      if (closed.node) {
         closed.node.end = closed === block ? tag.end : tag.start;
      }
   }

   if (keyword === "endblock") {
      if (rest.length > 1 || (rest.length === 1 && !isName(rest[0]))) {
         report(context, rest[0].start, rest[rest.length - 1].end, "Unexpected tokens after 'endblock'.");
      } else if (rest.length === 1 && block.name !== undefined && rest[0].value !== block.name) {
         report(context, rest[0].start, rest[0].end, `'endblock ${rest[0].value}' does not match 'block ${block.name}'.`);
      }
   } else if (rest.length > 0) {
      report(context, rest[0].start, rest[rest.length - 1].end, `Unexpected '${rest[0].value}' after '${keyword}'.`);
   }
}

function findLastBlock(context: Context, keyword: string): number {
   for (let index = context.blocks.length - 1; index >= 0; index -= 1) {
      if (context.blocks[index].keyword === keyword) {
         return index;
      }
   }
   return -1;
}

function parseFor(tag: Tag, keywordToken: Token, rest: Token[], context: Context): void {
   const inAt = findTopLevel(rest, (token) => isName(token, "in"));
   const defs: Definition[] = [];

   if (inAt < 0) {
      report(context, keywordToken.start, keywordToken.end, "'for' needs 'in': for <name> in <sequence>.");
      analyzeExpression(rest, context);
   } else {
      const targets = rest.slice(0, inAt);
      for (const target of targets.filter((token) => isName(token) && !nonVariables.has(token.value))) {
         defs.push(define(context, target, "for", { start: tag.start, end: Infinity }));
      }
      if (defs.length === 0) {
         report(context, keywordToken.start, keywordToken.end, "'for' needs a loop variable: for <name> in <sequence>.");
      }

      let iterable = rest.slice(inAt + 1);
      if (isName(iterable[iterable.length - 1], "recursive")) {
         iterable = iterable.slice(0, -1);
      }
      const filterAt = findTopLevel(iterable, (token) => isName(token, "if"));
      const condition = filterAt < 0 ? [] : iterable.slice(filterAt + 1);
      iterable = filterAt < 0 ? iterable : iterable.slice(0, filterAt);

      if (iterable.length === 0) {
         report(context, keywordToken.start, keywordToken.end, "'for' needs a sequence after 'in'.");
      } else {
         analyzeExpression(iterable, context);
      }
      if (condition.length > 0) {
         analyzeExpression(condition, context);
      }
   }
   openBlock(context, "for", tag, defs, undefined, keywordLabel(context, "for", keywordToken, rest));
}

function define(
   context: Context,
   token: Token,
   kind: DefinitionKind,
   scope?: { start: number; end: number },
): Definition {
   const definition: Definition = { name: token.value, kind, start: token.start, end: token.end, scope };
   context.definitions.push(definition);
   return definition;
}

function parseSet(tag: Tag, keywordToken: Token, rest: Token[], context: Context): void {
   if (rest.length === 0) {
      report(context, keywordToken.start, keywordToken.end, "'set' needs a variable name: set <name> = <value>.");
      return;
   }

   const assignAt = findTopLevel(rest, (token) => isOp(token, "="));
   if (assignAt < 0) {
      // Block form: {% set name %}...{% endset %}, optionally followed by filters.
      const nameToken = isName(rest[0]) ? rest[0] : undefined;
      if (nameToken) {
         define(context, nameToken, "set");
         analyzeExpression(rest.slice(1), context);
      } else {
         report(context, rest[0].start, rest[0].end, "Expected a variable name after 'set'.");
      }
      openBlock(context, "set", tag, [], undefined, {
         kind: "set",
         name: nameToken?.value ?? "set",
         detail: "block",
         selectionStart: (nameToken ?? keywordToken).start,
         selectionEnd: (nameToken ?? keywordToken).end,
      });
      return;
   }

   const targets = rest.slice(0, assignAt);
   const value = rest.slice(assignAt + 1);
   if (targets.length === 0) {
      report(context, rest[assignAt].start, rest[assignAt].end, "Expected a variable name before '='.");
   } else if (isName(targets[0]) && isOp(targets[1], ".")) {
      // `set ns.attribute = ...` reads the namespace object.
      analyzeExpression(targets, context, true);
   } else {
      for (const target of targets.filter((token) => isName(token) && !nonVariables.has(token.value))) {
         define(context, target, "set");
      }
   }
   if (value.length === 0) {
      report(context, rest[assignAt].start, rest[assignAt].end, "Expected a value after '='.");
   } else {
      analyzeExpression(value, context);
   }

   if (targets.length > 0) {
      addNode(
         context,
         {
            kind: "set",
            name: excerpt(context, targets),
            detail: value.length > 0 ? `= ${excerpt(context, value, 40)}` : "",
            selectionStart: targets[0].start,
            selectionEnd: targets[targets.length - 1].end,
         },
         tag.start,
         tag.end,
      );
   }
}

function parseParameters(tokens: readonly Token[], context: Context, defs: Definition[], tag: Tag): void {
   for (const parameter of splitTopLevel(tokens)) {
      if (parameter.length === 0) {
         continue;
      }
      if (isName(parameter[0])) {
         defs.push(define(context, parameter[0], "param", { start: tag.start, end: Infinity }));
      } else {
         report(context, parameter[0].start, parameter[0].end, "Expected a parameter name.");
      }
      if (isOp(parameter[1], "=")) {
         analyzeExpression(parameter.slice(2), context);
      }
   }
}

function parseMacro(tag: Tag, keywordToken: Token, rest: Token[], context: Context): void {
   const defs: Definition[] = [];
   let label: OutlineLabel | undefined;
   if (!isName(rest[0]) || !isOp(rest[1], "(")) {
      report(context, keywordToken.start, keywordToken.end, "'macro' needs a name and parameters: macro <name>(<parameters>).");
   } else {
      define(context, rest[0], "macro");
      const close = findMatchingParenthesis(rest, 1);
      if (close < 0) {
         report(context, rest[1].start, rest[1].end, "Unclosed '('.");
      } else {
         parseParameters(rest.slice(2, close), context, defs, tag);
         if (close < rest.length - 1) {
            report(context, rest[close + 1].start, rest[rest.length - 1].end, `Unexpected '${rest[close + 1].value}' after the macro parameters.`);
         }
      }
      label = {
         kind: "macro",
         name: `${rest[0].value}(${close < 0 ? "" : excerpt(context, rest.slice(2, close), 50)})`,
         detail: "macro",
         selectionStart: rest[0].start,
         selectionEnd: rest[0].end,
      };
   }
   openBlock(context, "macro", tag, defs, undefined, label);
}

function parseCall(tag: Tag, keywordToken: Token, rest: Token[], context: Context): void {
   const defs: Definition[] = [];
   let target = rest;
   if (isOp(rest[0], "(")) {
      const close = findMatchingParenthesis(rest, 0);
      if (close >= 0) {
         parseParameters(rest.slice(1, close), context, defs, tag);
         target = rest.slice(close + 1);
      }
   }
   if (target.length === 0) {
      report(context, keywordToken.start, keywordToken.end, "'call' needs a macro to call: call <macro>(<arguments>).");
   } else {
      analyzeExpression(target, context);
   }
   openBlock(context, "call", tag, defs, undefined, keywordLabel(context, "call", keywordToken, target));
}

function parseBlock(tag: Tag, keywordToken: Token, rest: Token[], context: Context): void {
   const name = rest[0];
   if (!isName(name)) {
      report(context, keywordToken.start, keywordToken.end, "'block' needs a name: block <name>.");
   } else {
      if (context.blockNames.has(name.value)) {
         report(context, name.start, name.end, `Block '${name.value}' is defined more than once.`);
      }
      context.blockNames.add(name.value);
      for (const extra of rest.slice(1).filter((token) => !isName(token, "scoped") && !isName(token, "required"))) {
         report(context, extra.start, extra.end, `Unexpected '${extra.value}' after the block name.`);
      }
   }
   const nameToken = isName(name) ? name : undefined;
   openBlock(context, "block", tag, [], nameToken?.value, {
      kind: "block",
      name: nameToken?.value ?? "block",
      detail: "block",
      selectionStart: (nameToken ?? keywordToken).start,
      selectionEnd: (nameToken ?? keywordToken).end,
   });
}

function parseWith(tag: Tag, keywordToken: Token, rest: Token[], context: Context): void {
   const defs: Definition[] = [];
   for (const assignment of splitTopLevel(rest)) {
      if (assignment.length === 0) {
         continue;
      }
      if (isName(assignment[0]) && isOp(assignment[1], "=") && assignment.length > 2) {
         analyzeExpression(assignment.slice(2), context);
         defs.push(define(context, assignment[0], "with", { start: tag.start, end: Infinity }));
      } else {
         report(context, assignment[0].start, assignment[assignment.length - 1].end, "Expected '<name> = <value>' in 'with'.");
      }
   }
   openBlock(context, "with", tag, defs, undefined, keywordLabel(context, "with", keywordToken, rest));
}

// `trans` variables are read from the context and are usable inside the block.
function parseTrans(tag: Tag, keywordToken: Token, rest: Token[], context: Context): void {
   const defs: Definition[] = [];
   for (const variable of splitTopLevel(rest)) {
      if (variable.length === 0) {
         continue;
      }
      if (isName(variable[0]) && isOp(variable[1], "=")) {
         analyzeExpression(variable.slice(2), context);
         defs.push(define(context, variable[0], "with", { start: tag.start, end: Infinity }));
      } else {
         analyzeExpression(variable, context);
         if (isName(variable[0])) {
            defs.push(define(context, variable[0], "with", { start: tag.start, end: Infinity }));
         }
      }
   }
   openBlock(context, "trans", tag, defs, undefined, keywordLabel(context, "trans", keywordToken, rest));
}

function parseTemplateStatement(tag: Tag, keyword: string, keywordToken: Token, rest: Token[], context: Context): void {
   // A literal template name is a single string; anything after it is a modifier.
   const modifierStart = rest[0]?.type === "string"
      ? 1
      : findTopLevel(rest, (token) => isName(token, "ignore") || isName(token, "with") || isName(token, "without") ||
         (keyword === "import" && isName(token, "as")) || (keyword === "from" && isName(token, "import")));
   const expression = modifierStart < 0 ? rest : rest.slice(0, modifierStart);
   const after = modifierStart < 0 || modifierStart >= rest.length ? [] : rest.slice(modifierStart);

   if (expression.length === 0) {
      report(context, keywordToken.start, keywordToken.end, `'${keyword}' needs a template name.`);
      return;
   }

   const paths = expression.length === 1 && expression[0].type === "string"
      ? [expression[0]]
      : keyword === "include" && isOp(expression[0], "[")
         ? expression.filter((token) => token.type === "string")
         : [];
   if (paths.length === 0) {
      analyzeExpression(expression, context);
   }

   const ignoreMissing = after.some((token) => isName(token, "ignore"));
   for (const path of paths) {
      context.references.push({
         path: path.value.replace(/\\(['"\\])/g, "$1"),
         kind: keyword as TemplateReference["kind"],
         start: path.start,
         end: path.end,
         ignoreMissing,
      });
   }

   if (keyword === "import" || keyword === "from") {
      parseImportTail(keyword, keywordToken, after, context);
   } else if (keyword === "include") {
      parseIncludeTail(after, context);
   } else if (after.length > 0) {
      report(context, after[0].start, after[after.length - 1].end, `Unexpected '${after[0].value}' after the template name.`);
   }

   const path = excerpt(context, expression, 50);
   const alias = keyword === "import" && isName(after[0], "as") && isName(after[1]) ? after[1] : undefined;
   const contextAt = after.findIndex((token) => isName(token, "with") || isName(token, "without"));
   const names = keyword === "from" ? after.slice(1, contextAt >= 0 ? contextAt : after.length) : [];
   addNode(
      context,
      {
         kind: keyword === "extends" ? "extends" : keyword === "include" ? "include" : "import",
         name: alias ? alias.value : `${keyword} ${path}`,
         detail: keyword === "import" ? `import ${path}` : keyword === "from" ? `import ${excerpt(context, names, 40)}` : "",
         selectionStart: (alias ?? keywordToken).start,
         selectionEnd: (alias ?? keywordToken).end,
      },
      tag.start,
      tag.end,
   );
}

function parseIncludeTail(tokens: Token[], context: Context): void {
   const words = tokens.map((token) => token.value).join(" ");
   const valid = ["", "ignore missing", "with context", "without context", "ignore missing with context", "ignore missing without context"];
   if (!valid.includes(words)) {
      report(context, tokens[0].start, tokens[tokens.length - 1].end, "Expected 'ignore missing', 'with context' or 'without context' after the template name.");
   }
}

function parseImportTail(keyword: string, keywordToken: Token, tokens: Token[], context: Context): void {
   const marker = keyword === "import" ? "as" : "import";
   if (!isName(tokens[0], marker)) {
      report(context, keywordToken.start, keywordToken.end, keyword === "import" ? "'import' needs 'as': import <template> as <name>." : "'from' needs 'import': from <template> import <names>.");
      return;
   }

   let names = tokens.slice(1);
   const contextAt = names.findIndex((token) => isName(token, "with") || isName(token, "without"));
   if (contextAt >= 0) {
      if (!isName(names[contextAt + 1], "context") || contextAt + 2 !== names.length) {
         report(context, names[contextAt].start, names[names.length - 1].end, "Expected 'with context' or 'without context'.");
      }
      names = names.slice(0, contextAt);
   }

   if (keyword === "import") {
      if (names.length === 1 && isName(names[0])) {
         define(context, names[0], "import");
      } else {
         report(context, keywordToken.start, keywordToken.end, "'import' needs a name after 'as'.");
      }
      return;
   }

   const imports = splitTopLevel(names).filter((part) => part.length > 0);
   if (imports.length === 0) {
      report(context, keywordToken.start, keywordToken.end, "'from' needs at least one name to import.");
   }
   for (const part of imports) {
      const valid = (part.length === 1 && isName(part[0])) || (part.length === 3 && isName(part[0]) && isName(part[1], "as") && isName(part[2]));
      if (valid) {
         define(context, part[part.length - 1], "import");
      } else {
         report(context, part[0].start, part[part.length - 1].end, "Expected '<name>' or '<name> as <alias>' after 'import'.");
      }
   }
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

function lineOf(context: Context, offset: number): number {
   let line = 0;
   while (line + 1 < context.lineStarts.length && context.lineStarts[line + 1] <= offset) {
      line += 1;
   }
   return line + 1;
}
