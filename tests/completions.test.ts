import assert from "node:assert/strict";
import test from "node:test";
import {
   explainFilterCompletion,
   formatVariableCompletionDocs,
   getJinjaCompletions,
} from "../src/completions";
import { explainJinjaAt } from "../src/explanations";

/** Completes at the `^` marker in `source`, which is removed before the request. */
function complete(source: string, custom: Record<string, string> = {}) {
   const cursor = source.indexOf("^");
   const text = source.replace("^", "");
   return { text, result: getJinjaCompletions(text, cursor, custom) };
}

function names(result: ReturnType<typeof getJinjaCompletions>, kind: "filter" | "variable"): string[] {
   return (result?.items ?? []).filter((item) => item.kind === kind).map((item) => item.name);
}

test("offers every standard filter after a pipe with official documentation", () => {
   const { result } = complete("{{ name|^ }}");
   const filters = names(result, "filter");

   for (const name of ["default", "upper", "tojson", "selectattr", "xmlattr"]) {
      assert.ok(filters.includes(name), `Expected standard filter ${name}`);
   }
   const upper = result?.items.find((item) => item.name === "upper");
   assert.equal(upper?.kind === "filter" && upper.explanation.custom, false);
   assert.match(upper?.kind === "filter" ? upper.explanation.documentationUrl : "", /builtin-filters/);
   assert.equal(names(result, "variable").length, 0);
});

test("offers custom filters from settings and from filters already used in the document", () => {
   const { result } = complete(
      "{{ a|userfilter0 }}{% set b = c|ext.userfilter1(2) %}{{ d | 'x|literal' | ^ }}{{ e|userfilter9 }}",
      { userfilter2: "Described in settings." },
   );
   const items = result?.items ?? [];
   const custom = items.flatMap((item) => (item.kind === "filter" && item.explanation.custom ? [item] : []));

   assert.deepEqual(
      custom.map((item) => item.name),
      ["ext.userfilter1", "userfilter0", "userfilter2", "userfilter9"],
   );
   assert.equal(custom.find((item) => item.name === "userfilter2")?.explanation.description, "Described in settings.");
   assert.ok(custom.every((item) => item.explanation.documentationUrl === ""));
   assert.ok(!names(result, "filter").includes("literal"));
});

test("does not offer the partially typed word as a custom filter", () => {
   const { result } = complete("{{ value|user^ }}");
   assert.ok(!names(result, "filter").includes("user"));
   assert.equal(result?.replaceEnd, result?.replaceStart! + 4);
});

test("offers filters when the pipe ends the previous line and when the tag is not closed yet", () => {
   const lineBreak = complete("{% set x = a|\n    ^ %}");
   assert.ok(names(lineBreak.result, "filter").includes("trim"));

   const unclosed = complete("{{ a|tr^");
   assert.ok(names(unclosed.result, "filter").includes("trim"));
   assert.equal(unclosed.result?.replaceStart, "{{ a|".length);
});

test("offers defined template variables in expressions and statement expressions", () => {
   const template = [
      '{% import "macros/json_helpers.jinja" as json %}',
      '{% from "macros/validators.jinja" import require, one_of as choose %}',
      "{% set total = 1 %}",
      "{% macro render(item, depth=0) %}{{ ^ }}{% endmacro %}",
   ].join("\n");
   const { text, result } = complete(template);
   const variables = names(result, "variable");

   assert.deepEqual(variables, ["choose", "depth", "item", "json", "render", "require", "total"].sort((l, r) => l.localeCompare(r)));
   assert.ok(!text.includes("^"));

   const choose = result?.items.find((item) => item.name === "choose");
   assert.ok(choose?.kind === "variable");
   assert.match(formatVariableCompletionDocs(choose), /imported template variable.*choose/);
   assert.match(formatVariableCompletionDocs(choose), /Defined by `\{% from .*one_of as choose %\}`/);
   assert.match(formatVariableCompletionDocs(choose), /Imported from `macros\/validators\.jinja`/);

   const inIf = complete("{% set total = 1 %}{% if ^ %}");
   assert.deepEqual(names(inIf.result, "variable"), ["total"]);
});

test("does not offer variables defined after the cursor or the definition being typed", () => {
   const { result } = complete("{{ ^ }}{% set later = 1 %}");
   assert.deepEqual(names(result, "variable"), []);

   const typing = complete("{% set first = 1 %}{% set sec^ %}");
   assert.equal(typing.result, undefined);
});

test("offers nothing outside expressions, in comments, strings, members, tests or binding positions", () => {
   const cases = [
      "plain ^ text",
      "{# note ^ #}",
      "{{ a }} after ^",
      '{{ "str ^" }}',
      "{{ user.^ }}",
      "{{ x is ^ }}",
      "{{ x is not ^ }}",
      "{% ^ %}",
      "{% if^ %}",
      "{% set ^ %}",
      "{% set a, ^ %}",
      "{% for ^ in items %}",
      "{% for a, ^ in items %}",
      "{% macro name(^) %}",
      "{% macro name(a, ^) %}",
      '{% import "x" as ^ %}',
      '{% from "x" import a, ^ %}',
      "{% block ^ %}",
   ];

   for (const source of cases) {
      assert.equal(complete(source).result, undefined, `Expected no completions for ${source}`);
   }
});

test("explains a filter suggestion exactly as the hover explains it once inserted", () => {
   const source = "{{ user.name|^ | upper }}";
   const { text, result } = complete(source, { userfilter0: "Described in settings." });
   const filterItem = (name: string) => {
      const item = result?.items.find((candidate) => candidate.name === name);
      assert.ok(item?.kind === "filter", `Expected filter suggestion ${name}`);
      return item;
   };

   const standard = explainFilterCompletion(text, result!, filterItem("default"));
   const inserted = text.slice(0, result!.replaceStart) + "default" + text.slice(result!.replaceEnd);
   const hover = explainJinjaAt(inserted, inserted.indexOf("default") + 1);
   assert.deepEqual(standard, hover);
   assert.match(standard.context, /user\.name/);
   assert.equal(standard.custom, false);
   assert.match(standard.documentationUrl, /builtin-filters/);

   const custom = explainFilterCompletion(text, result!, filterItem("userfilter0"), { userfilter0: "Described in settings." });
   assert.equal(custom.custom, true);
   assert.equal(custom.documentationUrl, "");
   assert.equal(custom.description, "Described in settings.");
   assert.match(custom.context, /user\.name/);
});

test("falls back to the general filter explanation while the tag is not closed", () => {
   const { text, result } = complete("{{ user.name|^");
   const item = result?.items.find((candidate) => candidate.name === "trim");
   assert.ok(item?.kind === "filter");

   const explanation = explainFilterCompletion(text, result!, item);
   assert.equal(explanation.kind, "filter");
   assert.equal(explanation.name, "trim");
   assert.equal(explanation.context, "");
});

test("offers variables for the iterable of a for loop and after whitespace-control markers", () => {
   const loop = complete("{% set items = [] %}{% for x in ^ %}");
   assert.deepEqual(names(loop.result, "variable"), ["items"]);

   const marker = complete("{% set items = [] %}{{- ^ -}}");
   assert.deepEqual(names(marker.result, "variable"), ["items"]);
});
