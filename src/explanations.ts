export type JinjaTokenKind =
   | "keyword"
   | "filter"
   | "test"
   | "operator"
   | "builtin"
   | "attribute"
   | "whitespace-control";

type JinjaSpan = {
   kind: "expression" | "statement" | "comment";
   contentStart: number;
   contentEnd: number;
   tagStart: number;
   tagEnd: number;
   whitespaceMarker?: {
      symbol: "-" | "+";
      side: "opening" | "closing";
      start: number;
   };
};

export interface JinjaExplanation {
   name: string;
   kind: JinjaTokenKind;
   description: string;
   context: string;
   /** Official documentation URL; empty for tokens without official docs, such as custom filters. */
   documentationUrl: string;
   custom: boolean;
   syntaxPreview?: string;
}

const templatesDocs = "https://jinja.palletsprojects.com/en/stable/templates/";
const apiDocs = "https://jinja.palletsprojects.com/en/stable/api/";

const keywords: Record<string, string> = {
   autoescape: "Enables or disables automatic HTML escaping for the enclosed block.",
   block: "Defines a named section that child templates can override.",
   break: "Exits the innermost loop immediately.",
   call: "Calls a macro with a caller block, allowing the macro to render the enclosed content.",
   continue: "Skips the rest of the current loop iteration and moves to the next item.",
   do: "Evaluates an expression for its side effects without rendering its result (requires the `do` extension).",
   elif: "Checks another condition when the preceding `if` or `elif` condition was false.",
   else: "Provides the fallback branch when preceding conditions are false, or when a loop has no items.",
   endautoescape: "Ends the automatic escaping block.",
   endblock: "Ends a named block.",
   endcall: "Ends the caller block passed to a macro.",
   endfilter: "Ends a block-level filter.",
   endfor: "Ends a loop block.",
   endif: "Ends a conditional block.",
   endmacro: "Ends a macro definition.",
   endraw: "Ends a raw block; its contents are output without Jinja parsing.",
   endset: "Ends a block assignment.",
   endtrans: "Ends a translation block (requires the i18n extension).",
   endwith: "Ends a block with local variables.",
   extends: "Makes this template inherit from a parent template.",
   filter: "Applies the named filter to all output in the enclosed block.",
   for: "Repeats the block for each item in the iterable after `in`.",
   from: "Imports selected names from another template or module.",
   if: "Renders the following block only when its condition is true.",
   import: "Imports another template as a module, usually to access its macros.",
   include: "Renders another template at this location.",
   in: "Separates a loop's target variable from the iterable it traverses.",
   macro: "Defines a reusable template function that can accept arguments.",
   "not": "Negates a condition or boolean expression.",
   pluralize: "Selects the plural translation form (requires the i18n extension).",
   raw: "Outputs the enclosed content literally without parsing Jinja syntax.",
   recursive: "Allows a loop to call itself recursively for nested data.",
   required: "Marks a block as required so a child template must override it.",
   scoped: "Keeps a block's surrounding context available to a block inside a loop.",
   set: "Assigns a value to a variable, or captures a block's rendered output.",
   trans: "Marks text for translation (requires the i18n extension).",
   with: "Creates a block with local variables.",
   as: "Introduces the alias or target name in an import statement.",
};

const filters: Record<string, string> = {
   abs: "Returns the absolute value of a number.",
   attr: "Gets an attribute from an object.",
   batch: "Groups items into batches of a specified size.",
   capitalize: "Capitalizes the first character and lowercases the rest.",
   center: "Centers a value in a string of the requested width.",
   default: "Uses a fallback value when the input is undefined (or false-like when requested).",
   dictsort: "Returns dictionary items sorted by key or value.",
   escape: "Escapes HTML-sensitive characters.",
   e: "Alias for `escape`; escapes HTML-sensitive characters.",
   filesizeformat: "Formats a byte count as a human-readable file size.",
   first: "Returns the first item in a sequence.",
   float: "Converts a value to a floating-point number, with an optional fallback.",
   forceescape: "Escapes HTML-sensitive characters even if the value is marked safe.",
   format: "Formats a value using printf-style string formatting.",
   groupby: "Groups items by an attribute and sorts the groups.",
   indent: "Indents lines in a string.",
   int: "Converts a value to an integer, with an optional fallback.",
   join: "Joins a sequence into a string using a separator.",
   last: "Returns the last item in a sequence.",
   length: "Returns the number of items in a sequence or mapping.",
   list: "Converts a value to a list.",
   lower: "Converts a string to lowercase.",
   map: "Applies an attribute lookup or filter to every item in a sequence.",
   max: "Returns the largest item in a sequence.",
   min: "Returns the smallest item in a sequence.",
   pprint: "Pretty-prints a value for debugging.",
   random: "Returns a random item from a sequence.",
   reject: "Filters out sequence items that pass a test.",
   rejectattr: "Filters out items whose attribute passes a test.",
   replace: "Replaces occurrences of a substring.",
   reverse: "Reverses a sequence or string.",
   round: "Rounds a number to a given precision.",
   safe: "Marks a value as safe so it is not escaped during HTML rendering.",
   select: "Keeps sequence items that pass a test.",
   selectattr: "Keeps items whose attribute passes a test.",
   slice: "Divides a sequence into a specified number of slices.",
   sort: "Sorts a sequence, optionally by attribute or case-insensitively.",
   string: "Converts a value to a string.",
   striptags: "Removes SGML/XML tags and converts character references.",
   sum: "Sums values in a sequence, optionally using an attribute.",
   title: "Converts a string to title case.",
   tojson: "Serializes a value to JSON and marks it safe for HTML documents.",
   trim: "Removes leading and trailing whitespace.",
   truncate: "Shortens a string to a specified length.",
   unique: "Returns unique items from a sequence.",
   upper: "Converts a string to uppercase.",
   urlencode: "URL-encodes a string or the keys and values of a mapping.",
   urlize: "Converts URLs and email addresses in text into links.",
   wordcount: "Counts the words in a string.",
   xmlattr: "Builds an escaped string of HTML/XML attributes from a mapping.",
};

const tests: Record<string, string> = {
   boolean: "Checks whether a value is a boolean.",
   callable: "Checks whether a value can be called.",
   defined: "Checks whether a value is defined.",
   divisibleby: "Checks whether a value is divisible by another number.",
   eq: "Checks whether two values are equal.",
   equalto: "Alias for `eq`; checks whether two values are equal.",
   escaped: "Checks whether a value is marked as safe for HTML.",
   even: "Checks whether a number is even.",
   false: "Checks whether a value is the boolean false.",
   filter: "Checks whether a named filter is available.",
   float: "Checks whether a value is a floating-point number.",
   ge: "Checks whether a value is greater than or equal to another.",
   greaterthan: "Alias for `gt`; checks whether a value is greater than another.",
   gt: "Checks whether a value is greater than another.",
   in: "Checks whether a value is contained in another value.",
   integer: "Checks whether a value is an integer.",
   iterable: "Checks whether a value can be iterated over.",
   le: "Checks whether a value is less than or equal to another.",
   lessthan: "Alias for `lt`; checks whether a value is less than another.",
   lower: "Checks whether a string is lowercase.",
   lt: "Checks whether a value is less than another.",
   mapping: "Checks whether a value is a mapping.",
   ne: "Checks whether two values are not equal.",
   none: "Checks whether a value is `None`.",
   number: "Checks whether a value is a number.",
   odd: "Checks whether a number is odd.",
   sameas: "Checks whether a value is the same object as another.",
   sequence: "Checks whether a value is a sequence.",
   string: "Checks whether a value is a string.",
   true: "Checks whether a value is the boolean true.",
   undefined: "Checks whether a value is undefined.",
   upper: "Checks whether a string is uppercase.",
};

const operators: Record<string, string> = {
   and: "Combines conditions; both sides must be true.",
   eq: "Checks whether the values on both sides are equal.",
   gte: "Checks whether the left value is greater than or equal to the right.",
   gt: "Checks whether the left value is greater than the right.",
   "==": "Checks whether the values on both sides are equal.",
   ">": "Checks whether the left value is greater than the right.",
   ">=": "Checks whether the left value is greater than or equal to the right.",
   "!=": "Checks whether the values on both sides are different.",
   lte: "Checks whether the left value is less than or equal to the right.",
   lt: "Checks whether the left value is less than the right.",
   "<": "Checks whether the left value is less than the right.",
   "<=": "Checks whether the left value is less than or equal to the right.",
   "in": "Checks whether the left value is contained in the right value.",
   "is": "Tests the value on the left using the test on the right.",
   ne: "Checks whether the values on both sides are different.",
   "not": "Negates the condition that follows.",
   or: "Combines conditions; at least one side must be true.",
   "~": "Concatenates values after converting them to strings.",
   "|": "Pipes the value on the left into the filter on the right.",
};

const globals: Record<string, string> = {
   cycler: "Creates a helper that cycles through a sequence of values.",
   dict: "Creates a dictionary.",
   joiner: "Creates a helper that emits a separator between repeated uses.",
   lipsum: "Generates placeholder Lorem Ipsum text.",
   namespace: "Creates an object for carrying values across template scopes.",
   range: "Creates a range of integers.",
};

const loopAttributes: Record<string, string> = {
   changed: "Returns true if the arguments differ from those passed to this method the previous time.",
   cycle: "Returns the next item from the values supplied to this method, cycling back to the start.",
   depth: "The nesting depth of the current recursive loop, starting at 1.",
   depth0: "The nesting depth of the current recursive loop, starting at 0.",
   first: "True when the current item is the first item in the loop.",
   index: "The current iteration number, starting at 1.",
   index0: "The current iteration number, starting at 0.",
   last: "True when the current item is the last item in the loop.",
   length: "The number of items in the sequence being iterated.",
   nextitem: "The item that will be visited in the next iteration.",
   previtem: "The item visited in the previous iteration.",
   revindex: "The number of iterations remaining, including the current one, starting at 1.",
   revindex0: "The number of iterations remaining, including the current one, starting at 0.",
};

const keywordDocs = `${templatesDocs}#list-of-control-structures`;
const expressionDocs = `${templatesDocs}#expressions`;
const filterDocs = `${templatesDocs}#builtin-filters`;
const testDocs = `${templatesDocs}#builtin-tests`;
const loopDocs = `${templatesDocs}#list-of-control-structures`;
const whitespaceDocs = `${templatesDocs}#whitespace-control`;

const symbolicOperators = ["==", "!=", ">=", "<=", ">", "<", "~", "|"];
const identifierPattern = /^[A-Za-z_][A-Za-z0-9_]*/;

/**
 * Explains the Jinja token at a text offset, or returns undefined outside Jinja syntax.
 *
 * Unknown names immediately following a filter pipe are identified as custom filters.
 */
export function explainJinjaAt(
   text: string,
   offset: number,
   customFilterDescriptions: Readonly<Record<string, string>> = {},
): JinjaExplanation | undefined {
   const span = findJinjaSpan(text, offset);
   if (!span) {
      return undefined;
   }

   if (span.whitespaceMarker) {
      return explainWhitespaceControl(text, span);
   }
   if (span.kind === "comment") {
      return undefined;
   }

   const relativeOffset = offset - span.contentStart;
   const content = text.slice(span.contentStart, span.contentEnd);
   const token = findToken(content, relativeOffset);
   if (!token) {
      return undefined;
   }

   const before = content.slice(0, token.start);
   const after = content.slice(token.end);
   const context = getContext(span.kind, token.name, before, after);

   if (token.kind === "member" && !isFilter(before)) {
      const loopMember = /^loop\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(token.name);
      if (loopMember && loopAttributes[loopMember[1]]) {
         return explanation(
            token.name,
            "attribute",
            loopAttributes[loopMember[1]],
            getLoopAttributeContext(text, offset, loopMember[1]),
            loopDocs,
         );
      }

      return explanation(
         token.name,
         "attribute",
         `Accesses the \`${token.name.slice(token.name.lastIndexOf(".") + 1)}\` attribute or item of \`${token.name.slice(0, token.name.lastIndexOf("."))}\`.`,
         `This template accesses \`${token.name}\` in the surrounding Jinja expression: \`${shorten(content.trim())}\`.`,
         expressionDocs,
      );
   }

   if (span.kind === "statement") {
      const statement = before.trim().length === 0;
      if (statement && keywords[token.name]) {
         return explanation(token.name, "keyword", keywords[token.name], context, keywordDocs);
      }
   }

   if (span.kind === "expression" || span.kind === "statement") {
      if (isFilter(before)) {
         return explainFilterName(token.name, context, customFilterDescriptions);
      }

      if (isTest(before) && tests[token.name]) {
         return explanation(token.name, "test", tests[token.name], context, testDocs);
      }

      if (span.kind === "expression" && globals[token.name]) {
         return explanation(token.name, "builtin", globals[token.name], context, apiDocs);
      }

      const description = operators[token.name];
      if (description && (isIdentifier(token.name) || token.kind === "operator")) {
         return explanation(token.name, "operator", description, context, expressionDocs);
      }

      if (span.kind === "expression") {
         const description = filters[token.name];
         if (description) {
            return explanation(token.name, "filter", description, context, filterDocs);
         }
         if (tests[token.name]) {
            return explanation(token.name, "test", tests[token.name], context, testDocs);
         }
      }
   }

   return undefined;
}

/**
 * Returns the names of all standard Jinja filters in alphabetical order.
 */
export function getStandardFilterNames(): string[] {
   return Object.keys(filters).sort();
}

/**
 * Explains a filter by name.
 *
 * Standard filters link to the official documentation. Any other name is a
 * custom filter supplied by the rendering application: it has no official
 * documentation URL and uses the configured description when one exists.
 *
 * @param name Filter name as written after the pipe.
 * @param context Source context shown with the explanation.
 * @param customFilterDescriptions Optional descriptions keyed by custom filter name.
 */
export function explainFilterName(
   name: string,
   context: string,
   customFilterDescriptions: Readonly<Record<string, string>> = {},
): JinjaExplanation {
   if (Object.hasOwn(filters, name)) {
      return explanation(name, "filter", filters[name], context, filterDocs);
   }

   const description = Object.hasOwn(customFilterDescriptions, name)
      ? customFilterDescriptions[name]
      : "This filter is not part of Jinja's built-in filters.";
   return explanation(name, "filter", description, context, "", true);
}

/**
 * Returns bundled standard-token entries used to populate the official-doc cache.
 */
export function getOfficialDocumentationTargets(): JinjaExplanation[] {
   const targets: JinjaExplanation[] = [];

   for (const [name, description] of Object.entries(keywords)) {
      targets.push(explanation(name, "keyword", description, "", keywordDocs));
   }
   for (const [name, description] of Object.entries(filters)) {
      targets.push(explanation(name, "filter", description, "", filterDocs));
   }
   for (const [name, description] of Object.entries(tests)) {
      targets.push(explanation(name, "test", description, "", testDocs));
   }
   for (const [name, description] of Object.entries(loopAttributes)) {
      targets.push(explanation(`loop.${name}`, "attribute", description, "", loopDocs));
   }
   targets.push(explanation("-", "whitespace-control", "", "", whitespaceDocs));

   return targets;
}

/**
 * Formats a hover with a Jinja-fenced preview so the token uses editor syntax colors.
 */
export function formatJinjaHover(
   explanation: JinjaExplanation,
   descriptionIsPlainText = false,
): string {
   const label = explanation.custom ? "Custom Jinja filter" : `Jinja ${explanation.kind}`;
   let syntax = explanation.syntaxPreview;
   const description =
      descriptionIsPlainText ? escapeRemoteMarkdown(explanation.description) : explanation.description;

   if (!syntax) {
      switch (explanation.kind) {
         case "keyword":
            syntax = `{% ${explanation.name} %}`;
            break;
         case "filter":
            syntax = `{{ value | ${explanation.name} }}`;
            break;
         case "test":
            syntax = `{{ value is ${explanation.name} }}`;
            break;
         case "operator":
            syntax = `{{ left ${explanation.name} right }}`;
            break;
         case "builtin":
            syntax = `{{ ${explanation.name}() }}`;
            break;
         case "attribute":
            syntax = `{{ ${explanation.name} }}`;
            break;
         case "whitespace-control":
            syntax = explanation.name;
            break;
      }
   }

   const link = explanation.documentationUrl
      ? `\n\n[Official Jinja documentation](${explanation.documentationUrl})`
      : "";
   return `${label}:\n\n\`\`\`jinja\n${syntax}\n\`\`\`\n\n${description}\n\n${explanation.context}${link}`;
}

function escapeRemoteMarkdown(value: string): string {
   return value.replace(/[\\`*_{}[\]()#+.!|>~-]/g, "\\$&");
}

function explanation(
   name: string,
   kind: JinjaTokenKind,
   description: string,
   context: string,
   documentationUrl: string,
   custom = false,
): JinjaExplanation {
   return { name, kind, description, context, documentationUrl, custom };
}

function findJinjaSpan(
   text: string,
   offset: number,
): JinjaSpan | undefined {
   const opening = /\{[{%#]/g;
   let match: RegExpExecArray | null;
   while ((match = opening.exec(text)) !== null) {
      const kind: JinjaSpan["kind"] =
         match[0] === "{{" ? "expression" : match[0] === "{%" ? "statement" : "comment";
      const closing = kind === "expression" ? "}}" : kind === "statement" ? "%}" : "#}";
      const rawContentStart = match.index + 2;
      const closingStart = text.indexOf(closing, rawContentStart);
      if (closingStart < 0) {
         return undefined;
      }
      const openingSymbol = text[rawContentStart];
      const openingControlSymbol: "-" | "+" | undefined =
         openingSymbol === "-" ? "-" : openingSymbol === "+" && kind === "statement" ? "+" : undefined;
      const openingMarker = openingControlSymbol
         ? { symbol: openingControlSymbol, side: "opening" as const, start: rawContentStart }
         : undefined;
      const closingSymbol = text[closingStart - 1];
      const closingControlSymbol: "-" | "+" | undefined =
         closingSymbol === "-" ? "-" : closingSymbol === "+" && kind === "statement" ? "+" : undefined;
      const closingMarker = closingControlSymbol
         ? { symbol: closingControlSymbol, side: "closing" as const, start: closingStart - 1 }
         : undefined;
      const normalizedStart = openingMarker ? rawContentStart + 1 : rawContentStart;
      const normalizedEnd =
         closingMarker && closingStart > normalizedStart ? closingStart - 1 : closingStart;
      const tagEnd = closingStart + closing.length;
      const common = {
         kind,
         contentStart: normalizedStart,
         contentEnd: normalizedEnd,
         tagStart: match.index,
         tagEnd,
      };
      if (openingMarker && offset === openingMarker.start) {
         return { ...common, whitespaceMarker: openingMarker };
      }
      if (closingMarker && offset === closingMarker.start) {
         return { ...common, whitespaceMarker: closingMarker };
      }
      if (offset >= normalizedStart && offset <= normalizedEnd) {
         return common;
      }
      opening.lastIndex = tagEnd;
   }
   return undefined;
}

function explainWhitespaceControl(text: string, span: JinjaSpan): JinjaExplanation {
   const marker = span.whitespaceMarker!;
   const tag = text.slice(span.tagStart, span.tagEnd);
   const tagContent = text
      .slice(span.contentStart, span.contentEnd)
      .trim();
   const tagKeyword = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(tagContent)?.[1];
   const tagType = span.kind === "statement" ? "block tag" : span.kind;
   let description: string;

   if (marker.symbol === "-") {
      const direction = marker.side === "opening" ? "before" : "after";
      description =
         `This \`-\` marker strips whitespace immediately ${direction} this Jinja ${tagType} from rendered output. ` +
         "It can remove spaces, tabs, and line breaks; unlike the block settings, it is an explicit local override.";
   } else if (marker.side === "opening") {
      description =
         "This \`+\` marker disables `lstrip_blocks` for this block tag. " +
         "If that option is enabled, Jinja normally strips spaces and tabs from the start of the line up to the block; this marker preserves them.";
   } else {
      description =
         "This \`+\` marker disables `trim_blocks` for this block tag. " +
         "If that option is enabled, Jinja normally removes the first newline after the block; this marker preserves it.";
   }

   const lineStart = text.lastIndexOf("\n", marker.start) + 1;
   const lineEndIndex = text.indexOf("\n", marker.start);
   const lineEnd = lineEndIndex < 0 ? text.length : lineEndIndex;
   const sourceLine = text.slice(lineStart, lineEnd).trim();
   const affectedSide = marker.side === "opening" ? "preceding" : "following";
   const context =
      `Here it is on the ${marker.side} delimiter${tagKeyword ? ` of the \`${tagKeyword}\` ${tagType}` : ` of this Jinja ${tagType}`}. ` +
      `It affects ${affectedSide} whitespace at this location. Source line: \`${shorten(sourceLine)}\`.`;
   const example =
      span.kind === "statement"
         ? marker.side === "opening"
            ? `{%${marker.symbol} ${tagKeyword ?? "if"} ... %}`
            : `{% ${tagKeyword ?? "if"} ... ${marker.symbol}%}`
         : span.kind === "expression"
           ? marker.side === "opening"
              ? `{{${marker.symbol} value }}`
              : `{{ value ${marker.symbol}}}`
           : marker.side === "opening"
             ? `{#${marker.symbol} comment #}`
             : `{# comment ${marker.symbol}#}`;

   return {
      name: marker.symbol,
      kind: "whitespace-control",
      description:
         `${description} By default, Jinja preserves spaces, tabs, and line breaks except for one trailing newline at the end of the rendered template. ` +
         "`trim_blocks` and `lstrip_blocks` are disabled unless the application enables them; the rendering application may configure these defaults differently.",
      context,
      documentationUrl: whitespaceDocs,
      custom: false,
      syntaxPreview: example,
   };
}

function findToken(
   content: string,
   offset: number,
): { name: string; start: number; end: number; kind: "word" | "operator" | "member" } | undefined {
   const clampedOffset = Math.max(0, Math.min(offset, content.length));
   const member = /\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+\b/g;
   let memberMatch: RegExpExecArray | null;
   while ((memberMatch = member.exec(content)) !== null) {
      const end = memberMatch.index + memberMatch[0].length;
      if (clampedOffset >= memberMatch.index && clampedOffset <= end) {
         return { name: memberMatch[0], start: memberMatch.index, end, kind: "member" };
      }
   }

   const word = /[A-Za-z_][A-Za-z0-9_]*/g;
   let match: RegExpExecArray | null;
   while ((match = word.exec(content)) !== null) {
      const end = match.index + match[0].length;
      if (clampedOffset >= match.index && clampedOffset <= end) {
         return { name: match[0], start: match.index, end, kind: "word" };
      }
   }

   for (const operator of symbolicOperators) {
      let start = content.indexOf(operator);
      while (start >= 0) {
         const end = start + operator.length;
         if (clampedOffset >= start && clampedOffset <= end) {
            return { name: operator, start, end, kind: "operator" };
         }
         start = content.indexOf(operator, end);
      }
   }

   return undefined;
}

function isFilter(before: string): boolean {
   return /\|\s*$/.test(before);
}

function isTest(before: string): boolean {
   return /\bis(?:\s+not)?\s*$/.test(before);
}

function isIdentifier(value: string): boolean {
   return identifierPattern.test(value);
}

function getContext(kind: "expression" | "statement" | "comment", name: string, before: string, after: string): string {
   if (kind === "statement" && /^\s*$/.test(before)) {
      const remainder = after.trim();
      if (name === "if" || name === "elif") {
         return remainder ? `This condition controls whether its template block renders: \`${shorten(remainder)}\`.` : "This condition decides whether its template block renders.";
      }
      if (name === "for") {
         return remainder ? `This loop iterates over the sequence in \`${shorten(remainder)}\`.` : "This loop repeats its block for each item in a sequence.";
      }
      if (name === "set") {
         return remainder ? `This assigns or captures a value using \`${shorten(remainder)}\`.` : "This assigns a value to a template variable.";
      }
      return `This \`${name}\` statement is part of the current template.`;
   }

   if (isFilter(before)) {
      const input = before.slice(0, before.lastIndexOf("|")).trim();
      return input
         ? `In this expression, it is applied to \`${shorten(input)}\` before the result is rendered.`
         : "In this expression, it transforms the value piped into it before rendering.";
   }

   if (isTest(before)) {
      const value = before.replace(/\bis(?:\s+not)?\s*$/, "").trim();
      return value
         ? `Here it tests whether \`${shorten(value)}\` meets this condition.`
         : "Here it checks whether the expression meets this condition.";
   }

   if (kind === "expression") {
      const left = before.trim();
      const right = after.trim();
      if (left || right) {
         return `Here it operates on${left ? ` \`${shorten(left)}\`` : ""}${left && right ? " and" : ""}${right ? ` \`${shorten(right)}\`` : ""}.`;
      }
      return "This token is part of a Jinja expression whose value is rendered.";
   }

   return `This \`${name}\` token is used in the current Jinja statement.`;
}

function getLoopAttributeContext(text: string, offset: number, attribute: string): string {
   const loopStack: string[] = [];
   const tagPattern = /\{%[-+]?([\s\S]*?)[-+]?%\}/g;
   let tag: RegExpExecArray | null;

   while ((tag = tagPattern.exec(text)) !== null && tag.index < offset) {
      const content = tag[1].trim();
      const keyword = /^([A-Za-z_][A-Za-z0-9_]*)\b/.exec(content)?.[1];
      if (keyword === "for") {
         const iterable = /^for\s+[\s\S]+?\s+in\s+([\s\S]+?)(?:\s+if\s+[\s\S]+)?$/.exec(content)?.[1];
         loopStack.push(iterable?.trim() ?? "the loop sequence");
      } else if (keyword === "endfor") {
         loopStack.pop();
      }
   }

   const iterable = loopStack[loopStack.length - 1];
   const loopDescription = iterable
      ? `the surrounding loop over \`${shorten(iterable)}\``
      : "the current loop";

   if (attribute === "last") {
      const conditional = findConditionalBody(text, offset);
      if (conditional && /^\s*,\s*$/.test(conditional)) {
         return `This checks whether the current item is the last item in ${loopDescription}; the surrounding conditional emits a comma only when another item follows.`;
      }
      return `This checks whether the current item is the last item in ${loopDescription}.`;
   }

   return `This reads \`${attribute}\` from the current iteration of ${loopDescription}.`;
}

function findConditionalBody(text: string, offset: number): string | undefined {
   const tagPattern = /\{%[-+]?([\s\S]*?)[-+]?%\}/g;
   const stack: Array<{ index: number; end: number; condition: string }> = [];
   let tag: RegExpExecArray | null;

   while ((tag = tagPattern.exec(text)) !== null) {
      const content = tag[1].trim();
      const keyword = /^([A-Za-z_][A-Za-z0-9_]*)\b/.exec(content)?.[1];
      if ((keyword === "if" || keyword === "elif") && tag.index < offset) {
         if (keyword === "if") {
            stack.push({ index: tag.index, end: tagPattern.lastIndex, condition: content });
         }
      } else if (keyword === "endif") {
         const start = stack.pop();
         if (start && start.index < offset && offset < tag.index && /\bloop\.last\b/.test(start.condition)) {
            return text.slice(start.end, tag.index);
         }
      }
   }

   return undefined;
}

function shorten(value: string): string {
   const compact = value.replace(/\s+/g, " ");
   return compact.length > 72 ? `${compact.slice(0, 69)}...` : compact;
}
