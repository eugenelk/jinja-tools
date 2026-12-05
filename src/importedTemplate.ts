/**
 * Returns a literal template path from an import statement at the text offset.
 *
 * Supports `{% import "path" as name %}` and
 * `{% from "path" import name %}`. Dynamic expressions are not resolved.
 */
export function getImportedTemplatePath(text: string, offset: number): string | undefined {
   const tagPattern = /\{%[-+]?([\s\S]*?)[-+]?%\}/g;
   let tag: RegExpExecArray | null;

   while ((tag = tagPattern.exec(text)) !== null) {
      const bodyStart = tag.index + 2 + (/^[+-]/.test(tag[0].slice(2)) ? 1 : 0);
      const bodyEnd = tagPattern.lastIndex - 2 - (/[+-]%\}$/.test(tag[0]) ? 1 : 0);
      if (offset < tag.index || offset > tagPattern.lastIndex) {
         continue;
      }

      const body = text.slice(bodyStart, bodyEnd).trim();
      const match = /^(?:import|from)\s+(['"])([^'"\\]*(?:\\.[^'"\\]*)*)\1(?:\s|$)/.exec(body);
      if (!match) {
         return undefined;
      }

      return match[2].replace(/\\(['"\\])/g, "$1");
   }

   return undefined;
}
