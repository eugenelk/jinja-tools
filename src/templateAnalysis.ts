import { ParsedTemplate, Problem, TemplateReference } from "./jinjaParser";

/**
 * Describes a template that an `extends`, `include`, `import` or `from` statement
 * loads but that cannot be found. Rendering fails with a missing-template error, so
 * it is reported as an error.
 *
 * @param reference The unresolved template reference.
 * @returns The error to report on the template name in the statement.
 */
export function missingTemplateProblem(reference: TemplateReference): Problem {
   return {
      start: reference.start,
      end: reference.end,
      message: `Template '${reference.path}' was not found: it is loaded by '${reference.kind}' but no such template exists in the workspace.`,
      severity: "error",
      code: "jinja.template-not-found",
   };
}

/**
 * Finds variables that are set with `{% set %}` but never read.
 *
 * The search spans a template and every template related to it through `extends`,
 * `include`, `import` and `from`, in either direction, because variables flow between
 * related templates: an included template reads what its includer set, and a child
 * template's variables are read by its parent. It is deliberately lenient to avoid
 * false alarms:
 *
 * - A set variable counts as used when any template of the family reads it, or reads an
 *   attribute of the same name, such as `module.name` for a variable exported by an
 *   imported template.
 * - A variable named `_` is a deliberate throwaway and is never reported.
 * - A `set` inside a loop or macro is treated as visible in the whole template.
 *
 * Variables that are read but never set are not reported: the rendering application
 * supplies most of a template's variables, so they cannot be told apart from mistakes.
 *
 * @param target Template whose problems are returned.
 * @param family The target and every related template.
 * @returns Warnings for set variables that are never used.
 */
export function findUnusedVariables(target: ParsedTemplate, family: readonly ParsedTemplate[]): Problem[] {
   const usedNames = new Set<string>();
   for (const template of family) {
      template.usages.forEach((usage) => usedNames.add(usage.name));
      template.members.forEach((member) => usedNames.add(member));
   }

   return target.definitions
      .filter((definition) => definition.kind === "set" && definition.name !== "_" && !usedNames.has(definition.name))
      .map((definition) => ({
         start: definition.start,
         end: definition.end,
         message: `'${definition.name}' is set but never used in this template or the templates related to it.`,
         severity: "warning" as const,
         code: "jinja.unused-variable",
         unnecessary: true,
      }));
}

