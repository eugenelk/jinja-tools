import {
   JinjaExplanation,
   explainFilterName,
   explainJinjaAt,
   getStandardFilterNames,
} from "./explanations";
import {
   TemplateVariableDefinition,
   findTemplateVariableDefinition,
   formatTemplateVariableDocs,
   getTemplateTags,
   getTemplateVariableDefinitions,
} from "./templateSymbols";

/** A filter suggestion, either a standard Jinja filter or a custom filter from the application. */
export interface FilterCompletion {
   kind: "filter";
   name: string;
   explanation: JinjaExplanation;
}

/** A suggestion for a template variable defined earlier in the template. */
export interface VariableCompletion {
   kind: "variable";
   name: string;
   definition: TemplateVariableDefinition;
   /** Trimmed source line holding the definition. */
   definitionLine: string;
}

export type JinjaCompletion = FilterCompletion | VariableCompletion;

/** Suggestions for one completion request and the text range they replace. */
export interface JinjaCompletionList {
   /** Offset where the word being completed starts. */
   replaceStart: number;
   /** Offset where the word being completed ends. */
   replaceEnd: number;
   items: JinjaCompletion[];
}

const stringPattern = /(["'])(?:\\.|(?!\1)[^\\])*\1/g;

// Positions where a statement introduces a new name rather than reading one.
const bindingPositions: readonly RegExp[] = [
   /^\s*(?:set|macro|block|endblock|import|from)\s+[\w\s,]*$/,
   /^\s*from\s+"\s*"\s+import\s+[\w\s,]*$/,
   /^\s*for\s+(?:(?!\bin\b)[\w\s,])*$/,
   /^\s*macro\s+[A-Za-z_]\w*\s*\((?:[^)]*,)?\s*$/,
   /^\s*with\s+(?:.*,)?\s*$/,
   /\bas\s+$/,
];

/**
 * Returns completions for the Jinja syntax at a text offset.
 *
 * - After a `|`, including across line breaks, every standard Jinja filter is
 *   offered together with the custom filters that are available. Custom filters
 *   come from `customFilterDescriptions` and from filters already used in the
 *   document. Neither needs to be defined anywhere for the application to use it.
 * - In other expression positions, the template variables defined before the
 *   offset are offered.
 *
 * Nothing is offered outside Jinja tags, in comments, in string literals, after a
 * `.` (attribute access), after the `is` test operator, or where a statement is
 * naming something new, such as the target of `set` or `for`.
 *
 * @param text Full template text.
 * @param offset Cursor offset in `text`.
 * @param customFilterDescriptions Custom filter descriptions keyed by filter name.
 * @returns The completion list, or undefined when no completion applies.
 */
export function getJinjaCompletions(
   text: string,
   offset: number,
   customFilterDescriptions: Readonly<Record<string, string>> = {},
): JinjaCompletionList | undefined {
   const position = getTagPosition(text, offset);
   if (!position) {
      return undefined;
   }

   const withoutStrings = position.before.replace(stringPattern, "");
   if (/["']/.test(withoutStrings)) {
      return undefined;
   }

   const blanked = blankStrings(position.before);
   const partial = /[A-Za-z_]\w*$/.exec(blanked)?.[0] ?? "";
   const prefix = blanked.slice(0, blanked.length - partial.length);
   if (prefix.endsWith(".")) {
      return undefined;
   }

   const replaceStart = offset - partial.length;
   const replaceEnd = offset + (/^\w*/.exec(text.slice(offset))?.[0].length ?? 0);

   if (/\|\s*$/.test(prefix)) {
      return {
         replaceStart,
         replaceEnd,
         items: getFilterCompletions(text, replaceStart, customFilterDescriptions),
      };
   }

   if (position.kind === "statement" && !canReadVariable(prefix)) {
      return undefined;
   }
   if (/\bis(?:\s+not)?\s+$/.test(prefix)) {
      return undefined;
   }

   return { replaceStart, replaceEnd, items: getVariableCompletions(text, replaceStart, position.tagStart) };
}

/**
 * Explains a filter suggestion exactly as the hover would if it were already typed.
 *
 * The suggestion is inserted into the template and explained in place, so the
 * result carries the same context as the hover, such as the expression the filter
 * is applied to. When the surrounding tag is not closed yet, it falls back to
 * the filter's general explanation.
 *
 * @param text Full template text the completions were requested for.
 * @param list Completion list that contains the suggestion.
 * @param completion Filter suggestion to explain.
 * @param customFilterDescriptions Custom filter descriptions keyed by filter name.
 */
export function explainFilterCompletion(
   text: string,
   list: Pick<JinjaCompletionList, "replaceStart" | "replaceEnd">,
   completion: FilterCompletion,
   customFilterDescriptions: Readonly<Record<string, string>> = {},
): JinjaExplanation {
   const inserted = text.slice(0, list.replaceStart) + completion.name + text.slice(list.replaceEnd);
   const inPlace = explainJinjaAt(inserted, list.replaceStart + 1, customFilterDescriptions);
   return inPlace?.kind === "filter" && inPlace.name === completion.name
      ? inPlace
      : explainFilterName(completion.name, "", customFilterDescriptions);
}

/**
 * Formats the documentation shown beside a variable suggestion.
 *
 * @param completion Variable suggestion to describe.
 * @returns Markdown text naming the variable kind, its definition line and any import source.
 */
export function formatVariableCompletionDocs(completion: VariableCompletion): string {
   return formatTemplateVariableDocs(
      completion.definition,
      completion.definitionLine,
      completion.definition.importedPath,
   );
}

function getTagPosition(
   text: string,
   offset: number,
): { kind: "expression" | "statement"; before: string; tagStart: number } | undefined {
   const opening = /\{[{%#]/g;
   const head = text.slice(0, offset);
   let last: RegExpExecArray | undefined;
   let match: RegExpExecArray | null;
   while ((match = opening.exec(head)) !== null) {
      last = match;
   }
   if (!last || last[0] === "{#") {
      return undefined;
   }

   const kind = last[0] === "{{" ? "expression" : "statement";
   const closing = kind === "expression" ? "}}" : "%}";
   const bodyStart = last.index + 2;
   const closingOffset = text.indexOf(closing, bodyStart);
   if (closingOffset >= 0 && closingOffset < offset) {
      return undefined;
   }

   const marker = text[bodyStart] === "-" || (kind === "statement" && text[bodyStart] === "+") ? 1 : 0;
   return { kind, before: text.slice(bodyStart + marker, offset), tagStart: last.index };
}

function blankStrings(value: string): string {
   return value.replace(stringPattern, (literal) => `"${" ".repeat(literal.length - 2)}"`);
}

function canReadVariable(prefix: string): boolean {
   // The first word of a statement is its keyword, not an expression.
   if (/^\s*$/.test(prefix)) {
      return false;
   }
   return !bindingPositions.some((pattern) => pattern.test(prefix));
}

function getFilterCompletions(
   text: string,
   replaceStart: number,
   customFilterDescriptions: Readonly<Record<string, string>>,
): FilterCompletion[] {
   const names = new Set(getStandardFilterNames());
   const customNames = new Set([
      ...Object.keys(customFilterDescriptions),
      ...findUsedFilterNames(text, replaceStart),
   ]);

   const completions: FilterCompletion[] = [];
   for (const name of [...names, ...[...customNames].sort()]) {
      if (completions.some((completion) => completion.name === name)) {
         continue;
      }
      completions.push({
         kind: "filter",
         name,
         explanation: explainFilterName(name, "", customFilterDescriptions),
      });
   }
   return completions;
}

// Collects non-standard names already used after a pipe, skipping the word being typed.
function findUsedFilterNames(text: string, replaceStart: number): string[] {
   const standard = new Set(getStandardFilterNames());
   const names = new Set<string>();

   for (const tag of getTemplateTags(text)) {
      if (tag.kind === "comment") {
         continue;
      }
      const body = blankStrings(tag.body);
      const filterPattern = /\|\s*([A-Za-z_]\w*(?:\.\w+)*)/g;
      let match: RegExpExecArray | null;
      while ((match = filterPattern.exec(body)) !== null) {
         const nameOffset = tag.bodyOffset + match.index + match[0].length - match[1].length;
         if (nameOffset !== replaceStart && !standard.has(match[1])) {
            names.add(match[1]);
         }
      }
   }
   return [...names];
}

// Names defined by the tag being edited are not available inside that same tag.
function getVariableCompletions(text: string, replaceStart: number, tagStart: number): VariableCompletion[] {
   const definitions = getTemplateVariableDefinitions(text).filter(
      (definition) => definition.offset < tagStart,
   );

   const completions: VariableCompletion[] = [];
   for (const name of new Set(definitions.map((definition) => definition.name))) {
      const definition = findTemplateVariableDefinition(definitions, name, replaceStart);
      if (definition) {
         completions.push({ kind: "variable", name, definition, definitionLine: getLine(text, definition.offset) });
      }
   }
   return completions.sort((left, right) => left.name.localeCompare(right.name));
}

function getLine(text: string, offset: number): string {
   const start = text.lastIndexOf("\n", offset - 1) + 1;
   const end = text.indexOf("\n", offset);
   return text.slice(start, end < 0 ? text.length : end).trim();
}
