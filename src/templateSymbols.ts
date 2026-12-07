export type TemplateVariableKind = "set" | "loop" | "macro" | "parameter" | "with" | "import";

export interface TemplateVariableDefinition {
   name: string;
   kind: TemplateVariableKind;
   offset: number;
   importedPath?: string;
   importedName?: string;
}

export interface TemplateVariableReference {
   name: string;
   rootName: string;
   memberName?: string;
   offset: number;
}

export interface TemplateTag {
   kind: "statement" | "expression" | "comment";
   body: string;
   bodyOffset: number;
   start: number;
   end: number;
}

const keywords = new Set(
   "autoescape block break call continue do elif else endautoescape endblock endcall endfilter endfor endif endmacro endraw endset endtrans endwith extends filter for from if import in macro not pluralize raw recursive required scoped set trans with as".split(
      " ",
   ),
);
const builtins = new Set(
   "abs attr batch capitalize center default dictsort e escape filesizeformat first float forceescape format groupby indent int join last length list lower map max min pprint random reject rejectattr replace reverse round safe select selectattr slice sort string striptags sum title tojson trim truncate unique upper urlencode urlize wordcount xmlattr boolean callable defined divisibleby eq equalto escaped even false filter ge greaterthan gt integer iterable le lessthan lt mapping ne none number odd sameas sequence true undefined".split(
      " ",
   ),
);

/**
 * Finds a template variable reference at an offset inside Jinja syntax.
 */
export function findTemplateVariableAt(
   text: string,
   offset: number,
): TemplateVariableReference | undefined {
   for (const tag of getTemplateTags(text)) {
      if (tag.kind === "comment" || offset < tag.bodyOffset || offset > tag.bodyOffset + tag.body.length) {
         continue;
      }

      const stringRanges = getStringRanges(tag.body);
      const chainPattern = /\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/g;
      let chain: RegExpExecArray | null;
      while ((chain = chainPattern.exec(tag.body)) !== null) {
         const start = chain.index;
         const end = start + chain[0].length;
         if (offset - tag.bodyOffset < start || offset - tag.bodyOffset > end) {
            continue;
         }
         if (stringRanges.some((range) => start < range.end && end > range.start)) {
            continue;
         }
         const rootName = chain[0].split(".")[0];
         // Whatever follows a pipe is a filter name, even across line breaks.
         if (/\|\s*$/.test(tag.body.slice(0, start))) {
            return undefined;
         }
         if (keywords.has(rootName) || builtins.has(rootName)) {
            return undefined;
         }

         return {
            name: chain[0],
            rootName,
            memberName: chain[0].includes(".") ? chain[0].slice(chain[0].indexOf(".") + 1) : undefined,
            offset: tag.bodyOffset + start,
         };
      }
   }

   return undefined;
}

/**
 * Collects template variable definitions, including imported aliases and macros.
 */
export function getTemplateVariableDefinitions(text: string): TemplateVariableDefinition[] {
   const definitions: TemplateVariableDefinition[] = [];

   for (const tag of getTemplateTags(text)) {
      if (tag.kind !== "statement") {
         continue;
      }

      const body = tag.body;
      const leadingWhitespace = /^\s*/.exec(body)?.[0].length ?? 0;
      const statement = body.slice(leadingWhitespace);
      const addName = (
         name: string,
         nameIndex: number,
         kind: TemplateVariableKind,
         importInfo?: { path: string; name?: string },
      ): void => {
         if (!name || keywords.has(name) || builtins.has(name)) {
            return;
         }
         definitions.push({
            name,
            kind,
            offset: tag.bodyOffset + leadingWhitespace + nameIndex,
            importedPath: importInfo?.path,
            importedName: importInfo?.name,
         });
      };

      let match = /^set\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(statement);
      if (match) {
         addName(match[1], leadingWhitespace + match.index + match[0].lastIndexOf(match[1]), "set");
         continue;
      }

      match = /^for\s+([\s\S]+?)\s+in\b/.exec(statement);
      if (match) {
         const target = match[1];
         const targetOffset = leadingWhitespace + match.index + "for ".length;
         for (const variable of findIdentifiers(target)) {
            addName(variable.name, targetOffset + variable.offset, "loop");
         }
         continue;
      }

      match = /^macro\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/.exec(statement);
      if (match) {
         const macroNameOffset = leadingWhitespace + match.index + "macro ".length;
         addName(match[1], macroNameOffset, "macro");
         const parametersStart = leadingWhitespace + match[0].indexOf("(") + 1;
         for (const parameter of findParameterNames(match[2])) {
            addName(parameter.name, parametersStart + parameter.offset, "parameter");
         }
         continue;
      }

      match = /^with\s+([\s\S]+?)(?:\s+scoped)?$/.exec(statement);
      if (match) {
         const assignmentsStart = leadingWhitespace + match.index + "with ".length;
         for (const variable of findAssignmentNames(match[1])) {
            addName(variable.name, assignmentsStart + variable.offset, "with");
         }
         continue;
      }

      match = /^import\s+(['"])([^'"]+)\1\s+as\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(statement);
      if (match) {
         const aliasOffset = leadingWhitespace + match.index + match[0].lastIndexOf(match[3]);
         addName(match[3], aliasOffset, "import", { path: match[2] });
         continue;
      }

      match = /^from\s+(['"])([^'"]+)\1\s+import\s+([\s\S]+?)(?:\s+with\s+context|\s+without\s+context)?$/.exec(statement);
      if (match) {
         const importedNamesStart = leadingWhitespace + match.index + match[0].indexOf(match[3]);
         for (const imported of findImportNames(match[3])) {
            addName(imported.alias, importedNamesStart + imported.offset, "import", {
               path: match[2],
               name: imported.name,
            });
         }
      }
   }

   return definitions;
}

/**
 * Describes a template variable kind for hovers and completion documentation.
 *
 * @param definition Variable definition to describe.
 * @returns A short label such as `template variable (set)` or `imported template`.
 */
export function describeTemplateVariableKind(definition: TemplateVariableDefinition): string {
   if (definition.kind === "import") {
      return definition.importedName ? "imported template variable" : "imported template";
   }
   return `template variable (${definition.kind})`;
}

/**
 * Formats the markdown shown for a template variable in hovers and completion documentation.
 *
 * @param definition Variable definition to describe.
 * @param definitionLine Source line holding the definition.
 * @param importedFrom Template path the variable was imported from, when it is an import.
 */
export function formatTemplateVariableDocs(
   definition: TemplateVariableDefinition,
   definitionLine: string,
   importedFrom?: string,
): string {
   let markdown = `${describeTemplateVariableKind(definition)}: \`${definition.name}\`\n\n`;
   markdown += `Defined by \`${definitionLine.trim().replace(/`/g, "\\`")}\``;
   if (importedFrom) {
      markdown += `\n\nImported from \`${importedFrom}\``;
   }
   return markdown;
}

/**
 * Resolves the closest definition for a name, preferring preceding definitions.
 */
export function findTemplateVariableDefinition(
   definitions: readonly TemplateVariableDefinition[],
   name: string,
   referenceOffset: number,
): TemplateVariableDefinition | undefined {
   const matches = definitions.filter((definition) => definition.name === name);
   return matches
      .filter((definition) => definition.offset <= referenceOffset)
      .sort((left, right) => right.offset - left.offset)[0] ?? matches[0];
}

/**
 * Splits template text into closed Jinja tags. An unclosed trailing tag is ignored.
 *
 * @param text Full template text.
 * @returns Tags in document order with the offset of their body, excluding delimiters
 * and whitespace-control markers.
 */
export function getTemplateTags(text: string): TemplateTag[] {
   const tags: TemplateTag[] = [];
   const openPattern = /\{[{%#]/g;
   let opening: RegExpExecArray | null;
   while ((opening = openPattern.exec(text)) !== null) {
      const kind: TemplateTag["kind"] =
         opening[0] === "{{" ? "expression" : opening[0] === "{%" ? "statement" : "comment";
      const closing = kind === "expression" ? "}}" : kind === "statement" ? "%}" : "#}";
      const rawBodyOffset = opening.index + 2;
      const closingOffset = text.indexOf(closing, rawBodyOffset);
      if (closingOffset < 0) {
         break;
      }
      const whitespaceStart =
         text[rawBodyOffset] === "-" || text[rawBodyOffset] === "+" ? 1 : 0;
      const whitespaceEnd =
         closingOffset > rawBodyOffset + whitespaceStart &&
         (text[closingOffset - 1] === "-" || text[closingOffset - 1] === "+")
            ? 1
            : 0;
      const bodyOffset = rawBodyOffset + whitespaceStart;
      const bodyEnd = closingOffset - whitespaceEnd;
      const tagEnd = closingOffset + closing.length;
      tags.push({
         kind,
         body: text.slice(bodyOffset, bodyEnd),
         bodyOffset,
         start: opening.index,
         end: tagEnd,
      });
      openPattern.lastIndex = tagEnd;
   }
   return tags;
}

function getStringRanges(text: string): Array<{ start: number; end: number }> {
   const ranges: Array<{ start: number; end: number }> = [];
   const stringPattern = /(["'])((?:\\.|(?!\1)[^\\])*)\1/g;
   let match: RegExpExecArray | null;
   while ((match = stringPattern.exec(text)) !== null) {
      ranges.push({ start: match.index, end: stringPattern.lastIndex });
   }
   return ranges;
}

function findIdentifiers(text: string): Array<{ name: string; offset: number }> {
   const identifiers: Array<{ name: string; offset: number }> = [];
   const pattern = /[A-Za-z_][A-Za-z0-9_]*/g;
   let match: RegExpExecArray | null;
   while ((match = pattern.exec(text)) !== null) {
      identifiers.push({ name: match[0], offset: match.index });
   }
   return identifiers;
}

function findParameterNames(text: string): Array<{ name: string; offset: number }> {
   return text
      .split(",")
      .flatMap((parameter) => {
         const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(parameter);
         return match
            ? [{ name: match[1], offset: text.indexOf(parameter) + match[0].lastIndexOf(match[1]) }]
            : [];
      });
}

function findAssignmentNames(text: string): Array<{ name: string; offset: number }> {
   const names: Array<{ name: string; offset: number }> = [];
   const pattern = /(?:^|,)\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/g;
   let match: RegExpExecArray | null;
   while ((match = pattern.exec(text)) !== null) {
      names.push({ name: match[1], offset: match.index + match[0].lastIndexOf(match[1]) });
   }
   return names;
}

function findImportNames(text: string): Array<{ name: string; alias: string; offset: number }> {
   const names: Array<{ name: string; alias: string; offset: number }> = [];
   const pattern = /([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?/g;
   let match: RegExpExecArray | null;
   while ((match = pattern.exec(text)) !== null) {
      names.push({
         name: match[1],
         alias: match[2] ?? match[1],
         offset: match.index + (match[2] ? match[0].lastIndexOf(match[2]) : 0),
      });
   }
   return names;
}
