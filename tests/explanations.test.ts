import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { explainJinjaAt, formatJinjaHover } from "../src/explanations";
import { getImportedTemplatePath } from "../src/importedTemplate";
import { OfficialDocumentationCache, extractOfficialDescription } from "../src/officialDocs";
import {
   findTemplateVariableAt,
   findTemplateVariableDefinition,
   getTemplateVariableDefinitions,
} from "../src/templateSymbols";

function explain(source: string, token: string, descriptions?: Readonly<Record<string, string>>) {
   const offset = source.indexOf(token) + Math.floor(token.length / 2);
   return explainJinjaAt(source, offset, descriptions);
}

test("explains statement keywords using their current condition or loop", () => {
   const conditional = explain("{% if user.is_active %}", "if");
   assert.equal(conditional?.kind, "keyword");
   assert.match(conditional?.context ?? "", /user\.is_active/);

   const loop = explain("{% for item in products %}", "for");
   assert.match(loop?.context ?? "", /products/);
});

test("explains built-in filters with context and official documentation", () => {
   const result = explain("{{ user.name|default('Guest') }}", "default");
   assert.equal(result?.kind, "filter");
   assert.equal(result?.custom, false);
   assert.match(result?.context ?? "", /user\.name/);
   assert.match(result?.documentationUrl ?? "", /jinja\.palletsprojects\.com.*builtin-filters/);
});

test("identifies custom filters and uses configured descriptions when available", () => {
   const result = explain("{{ account|format_currency }}", "format_currency", {
      format_currency: "Formats a number as a localized currency string.",
   });
   assert.equal(result?.custom, true);
   assert.equal(result?.documentationUrl, "");
   assert.doesNotMatch(formatJinjaHover(result!), /Official Jinja documentation/);
   assert.match(result?.description ?? "", /localized currency/);
   assert.match(result?.context ?? "", /account/);
});

test("explains built-in tests and returns no explanation outside Jinja syntax", () => {
   const result = explain("{% if user.email is defined %}", "defined");
   assert.equal(result?.kind, "test");
   assert.match(result?.documentationUrl ?? "", /builtin-tests/);
   assert.equal(explain("<p>defined</p>", "defined"), undefined);
   assert.equal(explain("{# if user #}", "if"), undefined);
});

test("explains Jinja operators with the expression operands as context", () => {
   const result = explain("{{ total >= threshold }}", ">=");
   assert.equal(result?.kind, "operator");
   assert.match(result?.context ?? "", /total/);
   assert.match(result?.context ?? "", /threshold/);
});

test("formats hover previews as Jinja code to inherit editor syntax colors", () => {
   const result = explain("{% if user.is_active %}", "if");
   assert.ok(result);

   const hover = formatJinjaHover(result);
   assert.match(hover, /```jinja\n\{% if %\}\n```/);
   assert.match(hover, /Official Jinja documentation/);
   assert.doesNotMatch(hover, /\*\*`if`\*\*/);
});

test("recognizes keywords and filters with whitespace-control markers", () => {
   const template = [
      "{%- for fld in workspace_folders +%}",
      '      { "path": "{{fld.path|unixpath}}", "name": "{{fld.name}}" }',
      "{% if not loop.last %},{% endif +%}",
      "{%- endfor +%}",
   ].join("\n");

   const forKeyword = explain(template, "for");
   assert.equal(forKeyword?.kind, "keyword");
   assert.match(forKeyword?.context ?? "", /workspace_folders/);

   const customFilter = explain(template, "unixpath", {
      unixpath: "Converts a filesystem path to Unix-style separators.",
   });
   assert.equal(customFilter?.custom, true);
   assert.match(customFilter?.context ?? "", /fld\.path/);

   const conditional = explain(template, "if");
   assert.equal(conditional?.kind, "keyword");
   assert.match(conditional?.context ?? "", /not loop\.last/);

   const endForKeyword = explain(template, "endfor");
   assert.equal(endForKeyword?.kind, "keyword");
});

test("recognizes tokens when either Jinja delimiter has whitespace control", () => {
   assert.equal(explain("{%- if ready -%}", "if")?.kind, "keyword");
   assert.equal(explain("{%+ if ready +%}", "if")?.kind, "keyword");
   assert.equal(explain("{{- user.name|default('x') -}}", "default")?.kind, "filter");
});

test("explains loop.last in its surrounding loop and separator conditional", () => {
   const template = [
      "{%- for fld in workspace_folders +%}",
      '      { "path": "{{fld.path|unixpath}}", "name": "{{fld.name}}" }{% if not loop.last %},{% endif +%}',
      "{%- endfor +%}",
   ].join("\n");
   const result = explain(template, "last");

   assert.equal(result?.kind, "attribute");
   assert.equal(result?.name, "loop.last");
   assert.match(result?.description ?? "", /last item in the loop/);
   assert.match(result?.context ?? "", /workspace_folders/);
   assert.match(result?.context ?? "", /comma only when another item follows/);
   assert.match(result?.documentationUrl ?? "", /jinja\.palletsprojects\.com/);
});

test("explains arbitrary multi-dot attributes and recognizes them as one hover target", () => {
   const result = explain("{{ user.profile.contact.email }}", "contact");
   assert.equal(result?.kind, "attribute");
   assert.equal(result?.name, "user.profile.contact.email");
   assert.match(result?.context ?? "", /user\.profile\.contact\.email/);

   const dotHover = explain("{{ user.profile.contact.email }}", ".");
   assert.equal(dotHover?.kind, "attribute");
});

test("explains minus whitespace markers in opening and closing delimiters", () => {
   const openingBlock = "{%- for item in items %}";
   const openingExplanation = explainJinjaAt(openingBlock, openingBlock.indexOf("-"));
   assert.equal(openingExplanation?.kind, "whitespace-control");
   assert.match(openingExplanation?.description ?? "", /strips whitespace immediately before/);
   assert.match(openingExplanation?.description ?? "", /spaces, tabs, and line breaks/);
   assert.match(openingExplanation?.context ?? "", /for.*Source line/);
   assert.match(openingExplanation?.documentationUrl ?? "", /#whitespace-control/);
   assert.match(formatJinjaHover(openingExplanation!), /```jinja\n\{%\- for \.\.\. %\}\n```/);

   const closingExpression = "{{ user.name -}}";
   const closingExplanation = explainJinjaAt(closingExpression, closingExpression.indexOf("-"));
   assert.equal(closingExplanation?.kind, "whitespace-control");
   assert.match(closingExplanation?.description ?? "", /strips whitespace immediately after/);
   assert.match(closingExplanation?.context ?? "", /following whitespace/);
});

test("explains plus markers as per-block overrides for Jinja whitespace settings", () => {
   const openingBlock = "{%+ if enabled %}";
   const openingExplanation = explainJinjaAt(openingBlock, openingBlock.indexOf("+"));
   assert.equal(openingExplanation?.kind, "whitespace-control");
   assert.match(openingExplanation?.description ?? "", /disables `lstrip_blocks`/);
   assert.match(openingExplanation?.description ?? "", /spaces and tabs from the start of the line/);

   const closingBlock = "{% if enabled +%}";
   const closingExplanation = explainJinjaAt(closingBlock, closingBlock.indexOf("+"));
   assert.equal(closingExplanation?.kind, "whitespace-control");
   assert.match(closingExplanation?.description ?? "", /disables `trim_blocks`/);
   assert.match(closingExplanation?.description ?? "", /first newline after the block/);
   assert.match(closingExplanation?.context ?? "", /following whitespace/);
});

test("explains whitespace control on comments and variable expressions", () => {
   const comment = "{#- note -#}";
   assert.match(
      explainJinjaAt(comment, comment.indexOf("-"))?.description ?? "",
      /strips whitespace immediately before/,
   );
   assert.match(
      explainJinjaAt(comment, comment.lastIndexOf("-"))?.description ?? "",
      /strips whitespace immediately after/,
   );

   const expression = "{{- value -}}";
   assert.match(
      explainJinjaAt(expression, expression.indexOf("-"))?.description ?? "",
      /strips whitespace immediately before/,
   );
   assert.match(
      explainJinjaAt(expression, expression.lastIndexOf("-"))?.description ?? "",
      /strips whitespace immediately after/,
   );
});

test("extracts static imports and from-import paths at any position in their tag", () => {
   const importStatement = '{%- import "macros/forms.jinja" as forms +%}';
   assert.equal(
      getImportedTemplatePath(importStatement, importStatement.indexOf("import")),
      "macros/forms.jinja",
   );
   assert.equal(
      getImportedTemplatePath(importStatement, importStatement.indexOf("forms")),
      "macros/forms.jinja",
   );

   const fromStatement = "{% from 'shared/macros.jinja' import render_field %}";
   assert.equal(
      getImportedTemplatePath(fromStatement, fromStatement.indexOf("render_field")),
      "shared/macros.jinja",
   );
});

test("does not treat dynamic paths or non-import Jinja statements as file imports", () => {
   const dynamic = "{% import template_name as macros %}";
   assert.equal(getImportedTemplatePath(dynamic, dynamic.indexOf("import")), undefined);
   const include = "{% include 'partial.jinja' %}";
   assert.equal(getImportedTemplatePath(include, include.indexOf("include")), undefined);
   assert.equal(getImportedTemplatePath("text without a tag", 2), undefined);
});

test("places variable definition navigation first in the editor context menu", () => {
   const manifest = JSON.parse(readFileSync("package.json", "utf8"));
   const contextMenu = manifest.contributes.menus["editor/context"];

   assert.equal(contextMenu[0].command, "jinjaTools.goToVariableDefinition");
   assert.equal(contextMenu[0].group, "navigation@0");
   assert.equal(contextMenu[1].command, "jinjaTools.openImportedTemplate");
   assert.equal(contextMenu[1].group, "navigation@1");
   assert.equal(contextMenu[2].command, "jinjaTools.explainToken");
   assert.equal(contextMenu[2].group, "navigation@2");
});

test("extracts filter and keyword descriptions from official Jinja documentation markup", () => {
   const filterHtml = [
      '<dl class="py function">',
      '<dt class="sig" id="jinja-filters.default">default</dt>',
      "<dd><p>Return the given default value if the value is undefined.</p>",
      "<p>Example usage: this paragraph should not be included.</p></dd>",
      "</dl>",
   ].join("");
   const filterExplanation = explain("{{ value|default }}", "default");
   assert.ok(filterExplanation);
   assert.equal(
      extractOfficialDescription(filterHtml, filterExplanation),
      "Return the given default value if the value is undefined.",
   );

   const keywordHtml =
      '<section id="if"><h3>If</h3><p>Tests a variable and renders a block conditionally.</p></section>';
   const keywordExplanation = explain("{% if ready %}", "if");
   assert.ok(keywordExplanation);
   assert.equal(
      extractOfficialDescription(keywordHtml, keywordExplanation),
      "Tests a variable and renders a block conditionally.",
   );
});

test("prefetches official documentation once and serves descriptions synchronously", async () => {
   const explanation = explain("{% if ready %}", "if");
   assert.ok(explanation);
   let requests = 0;
   const html =
      '<section id="if"><h3>If</h3><p>Checks whether the given condition is true.</p></section>';
   const stateValues = new Map<string, unknown>();
   const state = {
      get<T>(key: string): T | undefined {
         return stateValues.get(key) as T | undefined;
      },
      update(key: string, value: unknown): Promise<void> {
         stateValues.set(key, value);
         return Promise.resolve();
      },
   };
   const cache = new OfficialDocumentationCache(state, async (url, init) => {
      requests += 1;
      assert.equal(url, "https://jinja.palletsprojects.com/en/stable/templates/");
      assert.ok(init.signal);
      return { ok: true, text: async () => html };
   });

   assert.equal(cache.getDescription(explanation), undefined);
   assert.equal(requests, 0);
   cache.prefetch();
   cache.prefetch();
   await new Promise((resolve) => setTimeout(resolve, 0));

   assert.equal(cache.getDescription(explanation), "Checks whether the given condition is true.");
   assert.equal(requests, 1);

   const reopenedCache = new OfficialDocumentationCache(state, async () => {
      requests += 1;
      throw new Error("offline");
   });
   reopenedCache.prefetch();
   await new Promise((resolve) => setTimeout(resolve, 0));
   assert.equal(reopenedCache.getDescription(explanation), "Checks whether the given condition is true.");
   assert.equal(requests, 1);

   const formatted = formatJinjaHover(
      { ...explanation, description: cache.getDescription(explanation)! },
      true,
   );
   assert.match(formatted, /Checks whether the given condition is true/);
   assert.match(formatted, new RegExp(explanation.context.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("persists one-time official documentation failures and silently keeps bundled descriptions", async () => {
   const explanation = explain("{% if ready %}", "if");
   assert.ok(explanation);
   const stateValues = new Map<string, unknown>();
   const state = {
      get<T>(key: string): T | undefined {
         return stateValues.get(key) as T | undefined;
      },
      update(key: string, value: unknown): Promise<void> {
         stateValues.set(key, value);
         return Promise.resolve();
      },
   };
   let requests = 0;
   const failedCache = new OfficialDocumentationCache(state, async () => {
      requests += 1;
      throw new Error("offline");
   });

   failedCache.prefetch();
   await new Promise((resolve) => setTimeout(resolve, 0));

   assert.equal(failedCache.getDescription(explanation), undefined);
   assert.equal((stateValues.get("jinjaTools.officialDocs") as { status: string }).status, "failed");

   const nextSessionCache = new OfficialDocumentationCache(state, async () => {
      requests += 1;
      throw new Error("must not retry");
   });
   nextSessionCache.prefetch();
   await new Promise((resolve) => setTimeout(resolve, 0));

   assert.equal(requests, 1);
   assert.equal(nextSessionCache.getDescription(explanation), undefined);
});

test("does not repeat a documentation request left in progress by a previous session", async () => {
   const stateValues = new Map<string, unknown>([
      ["jinjaTools.officialDocs", { status: "loading" }],
   ]);
   const state = {
      get<T>(key: string): T | undefined {
         return stateValues.get(key) as T | undefined;
      },
      update(key: string, value: unknown): Promise<void> {
         stateValues.set(key, value);
         return Promise.resolve();
      },
   };
   let requests = 0;
   const cache = new OfficialDocumentationCache(state, async () => {
      requests += 1;
      throw new Error("must not retry");
   });

   cache.prefetch();
   await new Promise((resolve) => setTimeout(resolve, 0));
   assert.equal(requests, 0);
   assert.equal((stateValues.get("jinjaTools.officialDocs") as { status: string }).status, "failed");
});

test("indexes set, loop, macro, parameter, and with variables and resolves references", () => {
   const template = [
      "{% set account = user %}",
      "{% for item, index in accounts %}",
      "{% with label = item.name %}",
      "{{ account.name }} {{ item.name }} {{ index }} {{ label }}",
      "{% endwith %}",
      "{% endfor %}",
      "{% macro render_field(field, label='') %}{{ field }}{% endmacro %}",
      "{{ render_field(account) }}",
   ].join("\n");
   const definitions = getTemplateVariableDefinitions(template);

   for (const [name, kind] of [
      ["account", "set"],
      ["item", "loop"],
      ["index", "loop"],
      ["label", "with"],
      ["render_field", "macro"],
      ["field", "parameter"],
      ["label", "parameter"],
   ] as const) {
      assert.ok(
         definitions.some((definition) => definition.name === name && definition.kind === kind),
         `Expected ${name} to be indexed as ${kind}`,
      );
   }

   const accountOffset = template.lastIndexOf("account.name");
   const accountReference = findTemplateVariableAt(template, accountOffset);
   assert.equal(accountReference?.rootName, "account");
   const accountDefinition = findTemplateVariableDefinition(
      definitions,
      accountReference!.rootName,
      accountReference!.offset,
   );
   assert.equal(accountDefinition?.kind, "set");

   const itemOffset = template.indexOf("item.name");
   assert.equal(findTemplateVariableAt(template, itemOffset)?.rootName, "item");
});

test("indexes aliases and named imports, including aliases", () => {
   const template = [
      '{% import "shared/forms.jinja" as forms %}',
      '{% from "shared/macros.jinja" import render_field as field_renderer, input %}',
      "{{ forms.render_field() }} {{ field_renderer() }} {{ input() }}",
   ].join("\n");
   const definitions = getTemplateVariableDefinitions(template);

   const forms = definitions.find((definition) => definition.name === "forms");
   assert.equal(forms?.kind, "import");
   assert.equal(forms?.importedPath, "shared/forms.jinja");
   assert.equal(forms?.importedName, undefined);

   const renderer = definitions.find((definition) => definition.name === "field_renderer");
   assert.equal(renderer?.kind, "import");
   assert.equal(renderer?.importedPath, "shared/macros.jinja");
   assert.equal(renderer?.importedName, "render_field");

   const input = definitions.find((definition) => definition.name === "input");
   assert.equal(input?.importedPath, "shared/macros.jinja");
   assert.equal(input?.importedName, "input");

   const importedReference = findTemplateVariableAt(template, template.indexOf("forms.render_field") + 2);
   assert.equal(importedReference?.rootName, "forms");
   assert.equal(importedReference?.memberName, "render_field");

   const aliasReference = findTemplateVariableAt(template, template.indexOf("field_renderer()"));
   assert.equal(aliasReference?.rootName, "field_renderer");
});

test("does not resolve unknown identifiers or names inside Jinja strings as template variables", () => {
   const template = `{% set name = "literal" %} {{ name }} {{ unknown }} {{ "name" }}`;
   const reference = findTemplateVariableAt(template, template.indexOf("unknown") + 2);
   assert.equal(reference?.rootName, "unknown");
   const stringReference = findTemplateVariableAt(template, template.lastIndexOf("name") + 2);
   assert.equal(stringReference, undefined);
   assert.equal(findTemplateVariableDefinition(getTemplateVariableDefinitions(template), "unknown", 99), undefined);
});

test("treats every name after a pipe as a filter, even across line breaks", () => {
   const template = [
      "{% macro unixpath(p) %}{{ p }}{% endmacro %}",
      "{% set _ = pkg_folders.append(file._dir|pathprefix|",
      "                    repath(pkg._abspath, _absbuildfolder)|unixpath) %}",
   ].join("\n");

   for (const filter of ["pathprefix", "repath"]) {
      const offset = template.indexOf(filter) + 2;
      assert.equal(findTemplateVariableAt(template, offset), undefined, `${filter} is not a variable`);
      assert.equal(explainJinjaAt(template, offset)?.kind, "filter");
   }

   const unixpathOffset = template.lastIndexOf("unixpath") + 2;
   assert.equal(findTemplateVariableAt(template, unixpathOffset), undefined);
   const custom = explainJinjaAt(template, unixpathOffset);
   assert.equal(custom?.kind, "filter");
   assert.equal(custom?.custom, true);

   assert.equal(findTemplateVariableAt(template, template.indexOf("_absbuildfolder") + 2)?.rootName, "_absbuildfolder");
   assert.equal(findTemplateVariableAt(template, template.indexOf("pkg._abspath") + 2)?.rootName, "pkg");
});

test("treats dotted names after a pipe as one custom filter", () => {
   const template = "{{ value|ext.userfilter0(1) }}";
   const offset = template.indexOf("userfilter0") + 2;

   assert.equal(findTemplateVariableAt(template, offset), undefined);
   const result = explainJinjaAt(template, offset);
   assert.equal(result?.kind, "filter");
   assert.equal(result?.name, "ext.userfilter0");
   assert.equal(result?.custom, true);
});
