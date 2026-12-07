import assert from "node:assert/strict";
import test from "node:test";
import { parseTemplate } from "../src/jinjaParser";
import { findUnusedVariables, missingTemplateProblem } from "../src/templateAnalysis";
import { findRelatedTemplates, resolveTemplate } from "../src/templateGraph";

function unused(target: string, related: string[] = []): string[] {
   const parsedTarget = parseTemplate(target);
   const family = [parsedTarget, ...related.map((source) => parseTemplate(source))];
   return findUnusedVariables(parsedTarget, family).map((problem) => problem.message.split(" ")[0]);
}

test("never reports variables that are read but not set", () => {
   const source = "{{ missing }}{{ a.b }}{{ c[d] }}{% for i in [1] %}{% endfor %}{{ i }}{{ x|upper }}";
   assert.deepEqual(unused(source), []);
   assert.deepEqual(
      parseTemplate(source).problems.filter((problem) => problem.code === "jinja.undefined-variable"),
      [],
   );
});

test("warns about set variables that are never used anywhere in the family", () => {
   assert.deepEqual(unused("{% set a = 1 %}{% set b = 2 %}{{ b }}"), ["'a'"]);
   assert.deepEqual(unused("{% set _ = list.append(1) %}{% set used %}x{% endset %}"), ["'used'"]);
   // Used by a related template, directly or as a module attribute.
   assert.deepEqual(unused("{% set shared = 1 %}{% set exported = 2 %}", ["{{ shared }}{{ glb.exported }}"]), []);
   // Loop variables, macro parameters and imports are not set variables.
   assert.deepEqual(unused('{% for i in [1] %}{% endfor %}{% macro m(p) %}{% endmacro %}{% import "x" as y %}'), []);
   const [warning] = findUnusedVariables(parseTemplate("{% set a = 1 %}"), [parseTemplate("{% set a = 1 %}")]);
   assert.equal(warning.severity, "warning");
   assert.equal(warning.unnecessary, true);
   assert.equal(warning.code, "jinja.unused-variable");
});

test("checks usage across the templates of a real workspace family", () => {
   const globals = [
      "{% if umake is defined and umake %}",
      "{%    set umake_list =",
      "         (umake if (umake is iterable and umake is not string)",
      "                else ([umake] if (umake is string) else [])) %}",
      "{% else %}{% set umake_list = [] %}{% endif -%}",
      "{% set prj_list = [] %}{% set pkg_list = dependencies|selectattr('json', 'undefined')|list -%}",
      "{% set all = [] %}{% for pkg in pkg_list %}{% set _ = all.append(pkg._abspath|unixpath) %}{% endfor %}",
   ].join("\n");
   const workspace = '{% import "global_variables.jinja" as glb with context -%}{% for p in glb.prj_list %}{{ p }}{% endfor %}';

   // prj_list is read by the importing template as glb.prj_list; umake_list is used by nobody.
   assert.deepEqual(unused(globals, [workspace]), ["'umake_list'", "'umake_list'"]);
   assert.deepEqual(unused(workspace, [globals]), []);
});

test("reports a template that cannot be found as an error on its name", () => {
   const source = '{% import "macros/m.jinja" as m %}{% include "gone.jinja" %}{% include "opt.jinja" ignore missing %}';
   const [, include, optional] = parseTemplate(source).references;

   const problem = missingTemplateProblem(include);
   assert.equal(problem.severity, "error");
   assert.equal(problem.code, "jinja.template-not-found");
   assert.equal(source.slice(problem.start, problem.end), '"gone.jinja"');
   assert.match(problem.message, /Template 'gone.jinja' was not found: it is loaded by 'include'/);
   assert.equal(optional.ignoreMissing, true);
});

test("resolves template references relative to the file, its parents, the workspace roots, then by suffix", () => {
   const known = new Set([
      "/w/templates/a/page.jinja",
      "/w/templates/a/sub/part.jinja",
      "/w/templates/macros/m.jinja",
      "/w/other/base/api.jinja",
      "/w/other2/base/api.jinja",
   ]);
   const roots = ["/w"];

   assert.equal(resolveTemplate("/w/templates/a/page.jinja", "sub/part.jinja", known, roots), "/w/templates/a/sub/part.jinja");
   assert.equal(resolveTemplate("/w/templates/a/sub/part.jinja", "macros/m.jinja", known, roots), "/w/templates/macros/m.jinja");
   assert.equal(resolveTemplate("/w/templates/a/page.jinja", "../macros/m.jinja", known, roots), "/w/templates/macros/m.jinja");
   assert.equal(resolveTemplate("/w/templates/a/page.jinja", "Macros\\M.jinja", known, roots), "/w/templates/macros/m.jinja");
   assert.equal(resolveTemplate("/w/templates/a/page.jinja", "/w/other/base/api.jinja", known, roots), "/w/other/base/api.jinja");
   assert.equal(resolveTemplate("/w/other2/x.jinja", "base/api.jinja", known, roots), "/w/other2/base/api.jinja");
   assert.equal(resolveTemplate("/w/templates/a/page.jinja", "missing.jinja", known, roots), undefined);
});

test("finds the templates related to a template in either direction", () => {
   const edges = new Map([
      ["/child", ["/base", "/macros"]],
      ["/partial", ["/macros"]],
      ["/unrelated", ["/other"]],
   ]);

   assert.deepEqual(findRelatedTemplates("/macros", edges).sort(), ["/base", "/child", "/macros", "/partial"]);
   assert.deepEqual(findRelatedTemplates("/other", edges).sort(), ["/other", "/unrelated"]);
   assert.deepEqual(findRelatedTemplates("/alone", edges), ["/alone"]);
});
