/** The type of a JSON value, which decides how its symbol is shown. */
export type JsonSymbolKind = "object" | "array" | "string" | "number" | "boolean" | "null";

/** A property or array element of a JSON document, positioned by text offsets. */
export interface JsonSymbol {
   name: string;
   /** A short preview of a scalar value, empty for objects and arrays. */
   detail: string;
   kind: JsonSymbolKind;
   start: number;
   end: number;
   selectionStart: number;
   selectionEnd: number;
}

interface Value {
   kind: JsonSymbolKind;
   start: number;
   end: number;
}

const maxDetailLength = 40;

/**
 * Builds the outline of a JSON document that may be malformed.
 *
 * The parser never fails. It is meant for a template with its Jinja syntax blanked out
 * (see `maskJinja`), where statements such as `{% for %}` and `{% if %}` leave repeated
 * members, missing or extra commas, and unbalanced brackets. Stray commas, colons and
 * closing brackets are skipped, a missing colon is tolerated, and unfinished objects,
 * arrays and strings end where the text does.
 *
 * Every property and array element becomes a symbol, listed parent first so symbols nest
 * by range. Properties are named by their key and array elements by their index.
 *
 * @param masked Text with Jinja syntax replaced by filler of the same length.
 * @param original The unmasked text, used for names and previews so they keep their Jinja
 * expressions, such as `00-{{_name}}`. Defaults to `masked`.
 * @returns The symbols in document order, with ranges in offsets of `original`.
 */
export function buildJsonOutline(masked: string, original: string = masked): JsonSymbol[] {
   const symbols: JsonSymbol[] = [];
   let position = 0;

   const skipWhitespace = (): void => {
      while (position < masked.length && masked.charCodeAt(position) <= 32) {
         position += 1;
      }
   };

   const preview = (start: number, end: number): string => {
      const text = original.slice(start, end).replace(/\s+/g, " ").trim();
      return text.length > maxDetailLength ? `${text.slice(0, maxDetailLength - 1)}…` : text;
   };

   // Reads a string at `position` and returns its range, including the quotes.
   const readString = (): { start: number; end: number } => {
      const start = position;
      position += 1;
      while (position < masked.length && masked[position] !== '"' && masked[position] !== "\n") {
         position += masked[position] === "\\" ? 2 : 1;
      }
      position = Math.min(masked.length, masked[position] === '"' ? position + 1 : position);
      return { start, end: position };
   };

   const readValue = (): Value | undefined => {
      skipWhitespace();
      const start = position;
      const character = masked[position];
      if (character === "{") {
         position += 1;
         readMembers();
         return { kind: "object", start, end: position };
      }
      if (character === "[") {
         position += 1;
         readElements();
         return { kind: "array", start, end: position };
      }
      if (character === '"') {
         return { kind: "string", start, end: readString().end };
      }

      const word = /^[-+.\w]+/.exec(masked.slice(position, position + 64))?.[0];
      if (!word) {
         return undefined;
      }
      position += word.length;
      const kind = word === "true" || word === "false" ? "boolean" : /^[-+.\d]/.test(word) ? "number" : "null";
      return { kind, start, end: position };
   };

   // Adds a symbol in front of its children, then fills in what is known once the value is read.
   const addSymbol = (name: string, start: number, selectionStart: number, selectionEnd: number): number => {
      symbols.push({ name, detail: "", kind: "null", start, end: start, selectionStart, selectionEnd });
      return symbols.length - 1;
   };

   const finishSymbol = (index: number, value: Value): void => {
      const symbol = symbols[index];
      symbol.kind = value.kind;
      symbol.end = value.end;
      symbol.detail = value.kind === "object" || value.kind === "array" ? "" : preview(value.start, value.end);
   };

   function readMembers(): void {
      while (position < masked.length) {
         skipWhitespace();
         const character = masked[position];
         if (character === "}") {
            position += 1;
            return;
         }
         if (character === "]" || position >= masked.length) {
            return;
         }
         if (character !== '"') {
            position += 1;
            continue;
         }

         const key = readString();
         skipWhitespace();
         if (masked[position] === ":") {
            position += 1;
         }
         const index = addSymbol(original.slice(key.start + 1, Math.max(key.start + 1, key.end - 1)), key.start, key.start, key.end);
         const value = readValue();
         if (value) {
            finishSymbol(index, value);
         } else {
            symbols.splice(index, 1);
         }
      }
   }

   function readElements(): void {
      let count = 0;
      while (position < masked.length) {
         skipWhitespace();
         const character = masked[position];
         if (character === "]") {
            position += 1;
            return;
         }
         if (character === "}" || position >= masked.length) {
            return;
         }
         if (character === "," || character === ":") {
            position += 1;
            continue;
         }

         const start = position;
         const index = addSymbol(String(count), start, start, start);
         const value = readValue();
         if (value) {
            symbols[index].selectionEnd = Math.min(value.end, start + 1);
            finishSymbol(index, value);
            count += 1;
         } else {
            symbols.splice(index, 1);
            position += 1;
         }
      }
   }

   // A document can hold several top-level values when statements repeat or split them.
   while (position < masked.length) {
      skipWhitespace();
      const character = masked[position];
      if (character === "{") {
         position += 1;
         readMembers();
      } else if (character === "[") {
         position += 1;
         readElements();
      } else {
         position += 1;
      }
   }
   return symbols;
}
