/**
 * Returns whether a file name matches any configured Jinja file pattern.
 *
 * Patterns are filename globs. The `*` wildcard matches any number of
 * characters and `?` matches one character; matching is case-insensitive.
 */
export function matchesJinjaFile(filePath: string, patterns: readonly string[]): boolean {
   const filename = filePath
      .slice(Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")) + 1)
      .toLowerCase();

   return patterns.some((pattern) => {
      const glob = pattern.trim().toLowerCase();
      if (glob.length === 0) {
         return false;
      }

      const expression = glob
         .replace(/[.+^${}()|[\]\\]/g, "\\$&")
         .replace(/\*/g, ".*")
         .replace(/\?/g, ".");
      return new RegExp(`^${expression}$`).test(filename);
   });
}
