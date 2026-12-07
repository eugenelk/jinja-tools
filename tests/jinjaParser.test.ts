import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { getStandardFilterNames } from "../src/explanations";
import { filterSignatures, getFilterArity, hasFilterSignature } from "../src/filterSignatures";
import { parseTemplate } from "../src/jinjaParser";

function messages(source: string, customFilters: string[] = []): string[] {
   return parseTemplate(source, new Set(customFilters)).problems.map((problem) => problem.message);
}

test("reports unclosed tags, raw blocks and unterminated strings", () => {
   assert.match(messages("a {{ b")[0], /Unclosed '\{\{'/);
   assert.match(messages("{% if a")[0], /Unclosed '\{%'/);
   assert.match(messages("{% raw %}{% if %}")[0], /'raw' block is never closed/);
   assert.match(messages('{{ "abc }}')[0], /Unterminated string/);
   assert.deepEqual(messages('{{ "}}" }}{% raw %}{{ {% endraw %}{# {{ #}'), []);
});

test("pairs block statements and reports unclosed, unexpected and misordered ones", () => {
   assert.match(messages("{% if a %}x")[0], /'if' block is never closed/);
   assert.match(messages("{% endif %}")[0], /no open 'if' block/);
   assert.match(messages("{% if a %}{% for x in y %}{% endif %}{% endfor %}")[0], /'for' block on line 1 must be closed first/);
   assert.match(messages("{% else %}")[0], /'else' can only be used inside 'if' or 'for'/);
   assert.match(messages("{% if a %}{% else %}{% elif b %}{% endif %}")[0], /cannot follow 'else'/);
   assert.match(messages("{% break %}")[0], /inside a 'for' loop/);
   assert.deepEqual(
      messages("{% for x in y %}{% if x %}{% break %}{% elif y %}{% else %}{% endif %}{% else %}{% endfor %}"),
      [],
   );
});

test("reports unknown statements and statements missing required parts", () => {
   assert.match(messages("{% foo %}")[0], /Unknown Jinja statement 'foo'/);
   assert.match(messages("{% %}")[0], /Empty statement/);
   assert.match(messages("{% for x %}{% endfor %}")[0], /'for' needs 'in'/);
   assert.match(messages("{% for x in %}{% endfor %}")[0], /needs a sequence/);
   assert.match(messages("{% set %}")[0], /'set' needs a variable name/);
   assert.match(messages("{% set a = %}")[0], /Expected a value after '='/);
   assert.match(messages("{% macro m %}{% endmacro %}")[0], /'macro' needs a name and parameters/);
   assert.match(messages('{% import "a" %}')[0], /'import' needs 'as'/);
   assert.match(messages('{% from "a" import %}')[0], /at least one name/);
   assert.match(messages('{% include "a" bogus %}')[0], /'ignore missing'/);
   assert.match(messages("{% if %}{% endif %}")[0], /'if' needs an expression/);
   assert.match(messages("{% block %}{% endblock %}")[0], /'block' needs a name/);
   assert.match(messages("{% block a %}{% endblock b %}")[0], /does not match 'block a'/);
   assert.match(messages("{% block a %}{% endblock %}{% block a %}{% endblock %}")[0], /defined more than once/);
   assert.match(messages("{% if a %}{% endif x %}")[0], /Unexpected 'x' after 'endif'/);
   assert.deepEqual(
      messages('{% import "a" as b with context %}{% from "a" import c, d as e without context %}{% include "x" ignore missing with context %}{% set s %}x{% endset %}{% call(u) m(1) %}{% endcall %}{% filter upper|trim %}x{% endfilter %}'),
      [],
   );
});

test("reports expression syntax errors", () => {
   assert.match(messages("{{ }}")[0], /Empty expression/);
   assert.match(messages("{{ (a }}")[0], /Unclosed '\('/);
   assert.match(messages("{{ a) }}")[0], /Unmatched '\)'/);
   assert.match(messages("{{ [a) }}")[0], /Unmatched '\)'/);
   assert.match(messages("{{ a | }}")[0], /Expected a filter name after '\|'/);
   assert.match(messages("{{ a. }}")[0], /Expected an attribute name after '\.'/);
   assert.match(messages("{{ a && b }}")[0], /Unexpected character '&'/);
   assert.equal(messages("{{ a && b }}").length, 1);
   assert.match(messages("{{ a b }}")[0], /Unexpected 'b'/);
   assert.match(messages("{{ a = 1 }}")[0], /Use '=='/);
   assert.deepEqual(
      messages(
         '{{ "a" "b" }}{{ x is divisibleby 3 }}{{ x is not none and y in [1, 2] }}{{ f(a=1, b=[2]) if x else {"k": v}[k] }}{{ not a }}{{ a.0 }}',
      ),
      [],
   );
});

test("reports literal filter arguments of the wrong type, on the argument itself", () => {
   const source = '{{ s|truncate("long") }}{{ s|round(precision=none) }}{{ s|center([1]) }}{{ s|tojson(1.5) }}';
   const problems = parseTemplate(source).problems;

   assert.deepEqual(
      problems.map((problem) => source.slice(problem.start, problem.end)),
      ['"long"', "none", "[1]", "1.5"],
   );
   assert.ok(problems.every((problem) => problem.severity === "error" && problem.code === "jinja.filter-argument-type"));
   assert.match(problems[0].message, /Filter 'truncate': argument 'length' expects an integer, but a string was given/);
   assert.match(problems[1].message, /argument 'precision' expects an integer, but none was given/);
   assert.match(problems[2].message, /argument 'width' expects an integer, but a list was given/);
   assert.match(problems[3].message, /argument 'indent' expects an integer, a string or none, but a float was given/);

   assert.match(messages("{{ s|truncate(10.5) }}")[0], /expects an integer, but a float was given/);
   assert.match(messages('{{ s|replace("a", "b", "2") }}')[0], /argument 'count' expects an integer or none/);
   assert.match(messages("{{ s|trim(5) }}")[0], /argument 'chars' expects a string or none, but an integer was given/);
   assert.match(messages("{{ s|selectattr(['a']) }}")[0], /argument 'attribute' expects a string or an integer, but a list was given/);
   assert.match(messages("{{ s|sort(attribute={}) }}")[0], /argument 'attribute' expects a string, an integer or none, but a dictionary was given/);
});

test("accepts what Python and Jinja accept, and never judges values it cannot know", () => {
   assert.deepEqual(
      messages(
         [
            "{{ s|truncate(true) }}{{ s|truncate(-1) }}{{ s|truncate(length=10, killwords=1, leeway=none) }}",
            "{{ s|truncate(n) }}{{ s|truncate(10 + 5) }}{{ s|truncate(o.length) }}{{ s|truncate(width|int) }}",
            '{{ s|replace(1, 2) }}{{ s|join(1) }}{{ s|default(0, false) }}{{ s|default(none, none) }}',
            "{{ s|selectattr(1) }}{{ s|selectattr('a', 'equalto', 3) }}{{ s|select('odd') }}{{ s|format(1, a=2) }}",
            "{{ s|sort(attribute='n', reverse=true) }}{{ s|sort(attribute=none) }}{{ s|map(attribute='n') }}{{ s|map('upper') }}",
            '{{ s|userfilter(1, "a", foo=2) }}{{ s|replace(*args) }}{{ s|truncate(**options) }}{{ s|pprint(1, 2) }}',
         ].join("\n"),
      ),
      [],
   );
});

test("warns about a flag that is not a boolean, because a text is always true", () => {
   const [problem] = parseTemplate('{{ s|default("none", "true") }}').problems;

   assert.equal(problem.severity, "warning");
   assert.equal(problem.code, "jinja.filter-argument-type");
   assert.match(problem.message, /argument 'boolean' expects a boolean \(true or false\), but a string was given. A non-empty string is always true/);
   assert.deepEqual(messages("{{ s|default('a', 1) }}{{ s|default('a', none) }}{{ s|dictsort(case_sensitive=true) }}"), []);
   assert.equal(parseTemplate("{{ s|truncate(10, [1]) }}").problems[0].severity, "warning");
});

test("reports an argument value that the filter does not accept", () => {
   assert.match(messages('{{ s|round(2, "up") }}')[0], /argument 'method' must be 'common', 'ceil' or 'floor', not 'up'/);
   assert.match(messages('{{ s|dictsort(false, "name") }}')[0], /argument 'by' must be 'key' or 'value', not 'name'/);
   assert.deepEqual(messages('{{ s|round(2, "ceil") }}{{ s|round(method="floor") }}{{ s|dictsort(by="value") }}{{ s|round(2, mode) }}'), []);
});

test("reports keyword arguments a filter does not have, given twice, or out of order", () => {
   const source = "{{ s|truncate(lenght=10) }}{{ s|truncate(10, length=5) }}{{ s|truncate(length=5, 10) }}{{ s|replace(old='a', count=2) }}";
   const problems = parseTemplate(source).problems;

   assert.deepEqual(
      problems.map((problem) => source.slice(problem.start, problem.end)),
      ["lenght", "length", "10", "replace"],
   );
   assert.ok(problems.every((problem) => problem.severity === "error" && problem.code === "jinja.filter-arguments"));
   assert.match(problems[0].message, /Filter 'truncate' has no argument 'lenght'. Its arguments are: length, killwords, end and leeway./);
   assert.match(problems[1].message, /Filter 'truncate' got more than one value for argument 'length'/);
   assert.match(problems[2].message, /A positional argument cannot follow a keyword argument/);
   assert.match(problems[3].message, /Filter 'replace' is missing the required argument 'new'/);

   assert.match(messages("{{ s|round(precison=1) }}")[0], /Did you mean 'precision'\?/);
   // A keyword of a test or filter that select, reject and format pass on is not the filter's own.
   assert.deepEqual(messages("{{ s|select('divisibleby', num=3) }}{{ s|selectattr('a', 'in', seq=[1]) }}{{ s|format(a=1) }}"), []);
   assert.deepEqual(messages("{{ s|truncate(length=10, end='x', killwords=true, leeway=2) }}"), []);
});

test("checks the arguments of every standard filter that has a signature", () => {
   const standard = getStandardFilterNames();

   // Only filters whose parameters differ between Jinja versions, or that are handled separately, are left out.
   assert.deepEqual(
      standard.filter((name) => !hasFilterSignature(name)),
      ["map", "pprint"],
   );
   for (const name of Object.keys(filterSignatures)) {
      const [min, max] = getFilterArity(name)!;
      assert.ok(max >= min, name);
      // One argument more than a filter takes is always reported.
      if (Number.isFinite(max)) {
         const tooMany = Array.from({ length: max + 1 }, () => "x").join(", ");
         assert.match(messages(`{{ s|${name}(${tooMany}) }}`)[0], new RegExp(`Filter '${name}' takes`), name);
      }
   }

   // Standard filters that have no hover documentation here are checked all the same, and names that merely
   // exist on every object are not mistaken for filters.
   assert.match(messages("{{ s|d(1, true, 3) }}")[0], /Filter 'd' takes 0 to 2 arguments \(3 given\)/);
   assert.match(messages('{{ s|wordwrap("narrow") }}')[0], /argument 'width' expects a number, but a string was given/);
   // Jinja renders what Python accepts: a string indent for tojson and a float width for wordwrap.
   assert.deepEqual(messages('{{ s|tojson("  ") }}{{ s|tojson(2) }}{{ s|wordwrap(10.5) }}{{ s|wordwrap(10) }}'), []);
   assert.equal(hasFilterSignature("constructor"), false);
   assert.deepEqual(messages("{{ s|constructor(1)|toString(2)|hasOwnProperty(3) }}"), []);
});

test("checks the argument count of standard filters only", () => {
   assert.match(messages("{{ x|replace(1) }}")[0], /Filter 'replace' takes 2 to 3 arguments \(1 given\)/);
   assert.match(messages("{{ x|upper(1) }}")[0], /Filter 'upper' takes 0 arguments \(1 given\)/);
   assert.match(messages("{{ x|attr }}")[0], /Filter 'attr' takes 1 argument \(0 given\)/);
   assert.match(messages("{{ x|selectattr }}")[0], /at least 1/);
   assert.match(messages("{{ x|map }}")[0], /'map' needs a filter name/);
   assert.deepEqual(messages("{{ x|replace('a', 'b')|default(1, true)|map(attribute='n')|join(', ') }}"), []);
   assert.deepEqual(messages("{{ x|replace(*args) }}"), []);
   assert.deepEqual(messages("{{ x|userfilter0 }}{{ x|userfilter1(1, 2, 3)|ext.userfilter2 }}"), []);
});

test("suggests the nearest standard filter for a misspelled name unless it is declared custom", () => {
   const [problem] = parseTemplate("{{ x|uper }}").problems;
   assert.equal(problem.severity, "warning");
   assert.match(problem.message, /Unknown filter 'uper'. Did you mean 'upper'\?/);
   assert.deepEqual(messages("{{ x|uper }}", ["uper"]), []);
   assert.deepEqual(messages("{{ x|pathprefix|repath('a')|unixpath|uniquelist }}"), []);
});

test("records definitions, usages, members and template references", () => {
   const source = [
      '{% import "macros/m.jinja" as m with context %}',
      '{% from "macros/v.jinja" import require, one_of as choose %}',
      '{% extends "base.jinja" %}',
      '{% include ["a.jinja", "b.jinja"] ignore missing %}',
      "{% set total = items|length + extra %}",
      "{% for item in items if item.ok %}{{ item.name|default(x) }}{{ m.run(arg=1) }}{% endfor %}",
      "{{ maybe is defined and maybe }}{{ other|default(1) }}",
   ].join("\n");
   const parsed = parseTemplate(source);

   assert.deepEqual(parsed.problems, []);
   assert.deepEqual(
      parsed.definitions.map((definition) => `${definition.kind}:${definition.name}${definition.scope ? "*" : ""}`),
      ["import:m", "import:require", "import:choose", "set:total", "for:item*"],
   );
   assert.deepEqual(
      parsed.references.map((reference) => `${reference.kind}:${reference.path}:${reference.ignoreMissing}`),
      ["import:macros/m.jinja:false", "from:macros/v.jinja:false", "extends:base.jinja:false", "include:a.jinja:true", "include:b.jinja:true"],
   );
   assert.deepEqual(
      [...new Set(parsed.usages.map((usage) => usage.name))],
      ["items", "extra", "item", "x", "m", "maybe", "other"],
   );
   assert.deepEqual([...parsed.members].sort(), ["name", "ok", "run"]);
});

test("limits loop, macro and with variables to their block", () => {
   const source = "{% macro m(a, b=c) %}{{ a }}{% endmacro %}{% with w = 1 %}{{ w }}{% endwith %}{% for i in x %}{{ i }}{% endfor %}{{ i }}";
   const parsed = parseTemplate(source);
   const scoped = parsed.definitions.filter((definition) => definition.scope);

   assert.deepEqual(scoped.map((definition) => definition.name), ["a", "b", "w", "i"]);
   for (const definition of scoped) {
      assert.ok(Number.isFinite(definition.scope!.end), `${definition.name} scope is closed`);
   }
   const lastI = parsed.usages[parsed.usages.length - 1];
   assert.equal(lastI.name, "i");
   assert.ok(lastI.start > scoped.find((definition) => definition.name === "i")!.scope!.end);
});

function collectTemplates(folder: string): string[] {
   return readdirSync(folder).flatMap((name) => {
      const path = join(folder, name);
      return statSync(path).isDirectory() ? collectTemplates(path) : path.endsWith(".jinja") ? [path] : [];
   });
}

test("finds no syntax problems in the sample templates", { skip: !existsSync("test-files") }, () => {
   for (const file of collectTemplates("test-files")) {
      const problems = parseTemplate(readFileSync(file, "utf8")).problems;
      assert.deepEqual(problems, [], `${file} should be free of syntax problems`);
   }
});
