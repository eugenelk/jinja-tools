/**
 * Resolves the literal template path of an `extends`, `include`, `import` or `from`
 * statement to a known template file.
 *
 * The rendering application decides where templates are loaded from, so the search is
 * deliberately forgiving. Candidates are tried in this order: next to the referencing
 * file, in each parent folder of it, in each workspace root, and finally any known
 * template whose path ends with the reference, preferring the one closest to the
 * referencing file.
 *
 * Paths are lowercase, forward-slash paths such as `/c:/work/templates/page.jinja`.
 *
 * @param from Path of the template that contains the reference.
 * @param reference Template path as written in the statement.
 * @param known Paths of all known template files.
 * @param roots Workspace root folder paths.
 * @returns The path of the matching template, or undefined when none exists.
 */
export function resolveTemplate(
   from: string,
   reference: string,
   known: ReadonlySet<string>,
   roots: readonly string[],
): string | undefined {
   const wanted = reference.replace(/\\/g, "/").toLowerCase();
   const folders = [parentOf(from)];
   for (let folder = parentOf(folders[0]); folder !== folders[folders.length - 1]; folder = parentOf(folder)) {
      folders.push(folder);
   }
   folders.push(...roots);

   if (wanted.startsWith("/")) {
      return known.has(normalize(wanted)) ? normalize(wanted) : undefined;
   }
   for (const folder of folders) {
      const candidate = normalize(`${folder}/${wanted}`);
      if (known.has(candidate)) {
         return candidate;
      }
   }

   const suffix = `/${normalize(`/${wanted}`).slice(1)}`;
   return [...known]
      .filter((path) => path.endsWith(suffix))
      .sort((left, right) => commonPrefixLength(right, from) - commonPrefixLength(left, from))[0];
}

/**
 * Returns every template related to a template through references, in either direction.
 *
 * @param start Path of the template to start from.
 * @param edges References as a map from a template to the templates it references.
 * @returns The start template and all templates connected to it, directly or indirectly.
 */
export function findRelatedTemplates(start: string, edges: ReadonlyMap<string, readonly string[]>): string[] {
   const neighbours = new Map<string, Set<string>>();
   const link = (left: string, right: string): void => {
      if (!neighbours.has(left)) {
         neighbours.set(left, new Set());
      }
      neighbours.get(left)!.add(right);
   };
   for (const [from, targets] of edges) {
      for (const target of targets) {
         link(from, target);
         link(target, from);
      }
   }

   const seen = new Set([start]);
   const pending = [start];
   while (pending.length > 0) {
      for (const next of neighbours.get(pending.pop()!) ?? []) {
         if (!seen.has(next)) {
            seen.add(next);
            pending.push(next);
         }
      }
   }
   return [...seen];
}

function parentOf(path: string): string {
   const index = path.lastIndexOf("/");
   return index <= 0 ? "" : path.slice(0, index);
}

function normalize(path: string): string {
   const parts: string[] = [];
   for (const part of path.split("/")) {
      if (part === "..") {
         parts.pop();
      } else if (part !== "." && part !== "") {
         parts.push(part);
      }
   }
   return `/${parts.join("/")}`;
}

function commonPrefixLength(left: string, right: string): number {
   let index = 0;
   while (index < left.length && index < right.length && left[index] === right[index]) {
      index += 1;
   }
   return index;
}
