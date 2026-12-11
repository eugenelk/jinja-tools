import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getFoldStartLines } from "../src/folding";
import { maskJinja, parseTemplate } from "../src/jinjaParser";
import { RangedNode, filterControlFlow, hideItems, mergeByContainment, planOutlineExpansion, selectOutlineParts } from "../src/outline";
import { findRenderTarget, isCTarget, targetFileExtension } from "../src/renderTarget";

type Label = string;

function ranged(label: Label, start: number, end: number): RangedNode<Label> {
   return { start, end, value: label, children: [] };
}

function render(nodes: readonly RangedNode<Label>[]): string[] {
   return nodes.map((node) => (node.children.length > 0 ? `${node.value}(${render(node.children).join(" ")})` : node.value));
}

const template = [
   "{# target: json #}",
   '{% import "m.jinja" as m %}',
   '{% from "v.jinja" import a, b as c with context %}',
   '{% extends "base.jinja" %}',
   "{% set total = items|length %}",
   "{% macro kv(key, value=1) %}",
   "   {% if key %}x{% elif value %}y{% else %}z{% endif %}",
   "{% endmacro %}",
   "{% block content %}",
   '   {% for i in items %}{% include "p.jinja" %}{% endfor %}',
   "{% endblock content %}",
].join("\n");

function jinjaTree(source: string, includeControlFlow = true): string[] {
   const nodes = filterControlFlow(parseTemplate(source).outline, includeControlFlow);
   return render(mergeByContainment(nodes.map((node) => ranged(`${node.kind}:${node.name}`, node.start, node.end))));
}

test("reads the render target from a comment directive and defaults to text", () => {
   assert.deepEqual(findRenderTarget(template), {
      target: "json",
      declared: "json",
      start: 0,
      end: template.indexOf("\n"),
   });
   assert.equal(findRenderTarget("{#target:YAML#}").target, "yaml");
   assert.equal(findRenderTarget("{# nothing #}").target, "text");
   assert.deepEqual(findRenderTarget("{{ x }}"), { target: "text" });
   for (const name of ["text", "json", "html", "xml", "yaml", "h", "c", "cpp", "make"]) {
      assert.equal(findRenderTarget(`{# target: ${name} #}`).target, name);
   }
});

test("detects the render target without regard to case in the directive and the filename", () => {
   for (const directive of ["{# TARGET: JSON #}", "{# Target:Json #}", "{# tArGeT : jSoN #}"]) {
      assert.equal(findRenderTarget(directive).target, "json", directive);
   }
   assert.equal(findRenderTarget("{# TARGET: CPP #}").target, "cpp");
   assert.equal(findRenderTarget("{# Target: C++ #}").target, "cpp");
   assert.equal(findRenderTarget("{# target: Yml #}").target, "yaml");
   assert.equal(findRenderTarget("", "Module.CPP.Jinja").target, "cpp");
   assert.equal(findRenderTarget("", "MODULE.H.JINJA").target, "h");
});

test("detects the same render target regardless of spacing around the colon", () => {
   for (const comment of ["{#target:json#}", "{#target:  json#}", "{#target : json#}"]) {
      assert.equal(findRenderTarget(`${comment}\n{}`, "config.yaml.jinja").target, "json", comment);
   }
});

test("requires a standalone single-line comment for a render target directive", () => {
   const comment = "{# target: yaml #}";
   const source = `\r\n   ${comment}  \r\n{}`;
   assert.deepEqual(findRenderTarget(source, "config.json.jinja"), {
      target: "yaml",
      declared: "yaml",
      start: source.indexOf(comment),
      end: source.indexOf(comment) + comment.length,
   });

   for (const ignored of [
      `prefix ${comment}`,
      `${comment} suffix`,
      `${comment}{# other comment #}`,
      "{# target:\n yaml #}",
      "{# target: yaml\n#}",
      "{{#target: yaml#}}",
      "{#\n   {{#target: yaml#}}\n#}",
   ]) {
      assert.deepEqual(findRenderTarget(ignored, "config.json.jinja"), { target: "json" }, ignored);
   }
   assert.deepEqual(parseTemplate("prefix {# target: toml #}").problems, []);
});

test("accepts short C and C++ targets and existing aliases in any case", () => {
   const target = (name: string) => findRenderTarget(`{# target: ${name} #}`).target;

   assert.equal(target("H"), "h");
   assert.equal(target("C_H"), "h");
   assert.equal(target("C"), "c");
   assert.equal(target("CPP"), "cpp");
   assert.equal(target("c++"), "cpp");
   assert.equal(target("cxx"), "cpp");
   assert.equal(target("yml"), "yaml");
   assert.equal(target("MK"), "make");
   assert.equal(target("Makefile"), "make");
   assert.equal(target("csharp"), "text");

   assert.deepEqual(parseTemplate("{# target: cpp #}").problems, []);
   assert.equal(parseTemplate("{# target: csharp #}").problems[0].code, "jinja.render-target");
   assert.match(parseTemplate("{# target: csharp #}").problems[0].message, /h, c, cpp/);
   for (const removed of ["h-source", "c-header", "c-source", "cpp-source", "c++-source"]) {
      assert.equal(target(removed), "text");
      assert.equal(parseTemplate(`{# target: ${removed} #}`).problems[0].code, "jinja.render-target");
   }
});

test("infers the render target from the final identifier before .jinja", () => {
   const cases = [
      ["settings.json.jinja", "json"],
      ["module.h.jinja", "h"],
      ["module.c.jinja", "c"],
      ["module.cpp.jinja", "cpp"],
      ["page.html.jinja", "html"],
      ["schema.xml.jinja", "xml"],
      ["config.yaml.jinja", "yaml"],
      ["config.yml.jinja", "yaml"],
      ["config.YmL.jinja", "yaml"],
      [String.raw`C:\templates.with.dots\config.debug.JSON.JINJA`, "json"],
      [".json.jinja", "json"],
      ["rules.mk.jinja", "make"],
      ["rules.MAK.jinja", "make"],
      ["rules.make.jinja", "make"],
      ["Makefile.jinja", "make"],
      ["GNUmakefile.jinja", "make"],
      [String.raw`C:\build\makefile.JINJA`, "make"],
   ] as const;
   for (const [path, target] of cases) {
      assert.deepEqual(findRenderTarget("", path), { target }, path);
   }

   for (const path of [
      "template.jinja",
      "json.jinja",
      "config..jinja",
      "config.json.j2",
      "config.json.jinja.bak",
      "config.toml.jinja",
      "module.h-source.jinja",
      "module.c-header.jinja",
      "module.c-source.jinja",
      "module.cpp-source.jinja",
      "module.c++-source.jinja",
      "config.constructor.jinja",
      "config.__proto__.jinja",
      String.raw`C:\templates.json\template.jinja`,
   ]) {
      assert.deepEqual(findRenderTarget("", path), { target: "text" }, path);
   }
});

test("gives a directive precedence over an inferred filename target", () => {
   assert.equal(findRenderTarget("{# target: html #}", "config.json.jinja").target, "html");
   assert.equal(findRenderTarget("{# target: text #}", "config.json.jinja").target, "text");
   assert.equal(findRenderTarget("{# target: toml #}", "config.json.jinja").target, "text");
   assert.equal(findRenderTarget("{# target: yaml #}\n{# target: c #}", "config.json.jinja").target, "yaml");
});

test("maps each target to the file extension of its language and recognizes the C and C++ targets", () => {
   assert.deepEqual(
      (["json", "html", "xml", "yaml", "h", "c", "cpp", "make"] as const).map(targetFileExtension),
      ["json", "html", "xml", "yaml", "h", "c", "cpp", "mk"],
   );
   assert.deepEqual(
      (["json", "html", "xml", "yaml", "h", "c", "cpp", "make"] as const).map(isCTarget),
      [false, false, false, false, true, true, true, false],
   );
   for (const target of ["h", "c", "cpp", "make"] as const) {
      assert.deepEqual(selectOutlineParts("all", target), { jinja: true, standard: true });
      assert.deepEqual(selectOutlineParts("target", target), { jinja: false, standard: true });
   }
});

test("treats an unsupported render target as text and warns about it", () => {
   const comment = "{# TARGET: TOML #}";
   const source = `   ${comment}  \n{}`;
   assert.equal(findRenderTarget(source).target, "text");
   assert.equal(findRenderTarget(source).declared, "TOML");
   const [warning] = parseTemplate(source).problems;
   assert.equal(warning.severity, "warning");
   assert.equal(warning.code, "jinja.render-target");
   assert.match(warning.message, /Unsupported render target 'TOML'.*text, json, html, xml, yaml/);
   assert.equal(source.slice(warning.start, warning.end), comment);
   assert.deepEqual(parseTemplate(template).problems, []);
});

test("builds the Jinja outline from macros, blocks, variables, imports and control flow", () => {
   assert.deepEqual(jinjaTree(template), [
      "import:m",
      'import:from "v.jinja"',
      'extends:extends "base.jinja"',
      "set:total",
      "macro:kv(key, value=1)(if:if key(branch:elif value branch:else))",
      'block:content(for:for i in items(include:include "p.jinja"))',
   ]);

   const nodes = parseTemplate(template).outline;
   const find = (name: string) => nodes.find((node) => node.name === name)!;
   assert.equal(find("m").detail, 'import "m.jinja"');
   assert.equal(find('from "v.jinja"').detail, "import a, b as c");
   assert.equal(find("total").detail, "= items|length");
   assert.equal(template.slice(find("kv(key, value=1)").selectionStart, find("kv(key, value=1)").selectionEnd), "kv");
});

test("hides control flow but keeps what it contains", () => {
   assert.deepEqual(jinjaTree(template, false), [
      "import:m",
      'import:from "v.jinja"',
      'extends:extends "base.jinja"',
      "set:total",
      "macro:kv(key, value=1)",
      'block:content(include:include "p.jinja")',
   ]);
});

test("ends each outline range at the closing tag, and each branch before the next one", () => {
   const source = "{% if a %}x{% elif b %}y{% else %}z{% endif %}{% macro m() %}";
   const nodes = parseTemplate(source).outline;
   const text = (name: string) => {
      const node = nodes.find((candidate) => candidate.name === name)!;
      return source.slice(node.start, node.end);
   };

   assert.equal(text("if a"), "{% if a %}x{% elif b %}y{% else %}z{% endif %}");
   assert.equal(text("elif b"), "{% elif b %}y");
   assert.equal(text("else"), "{% else %}z");
   // An unclosed block runs to the end of the text.
   assert.equal(text("m()"), "{% macro m() %}");
});

test("selects which outlines a document gets from the mode and the render target", () => {
   assert.deepEqual(selectOutlineParts("all", "json"), { jinja: true, standard: true });
   assert.deepEqual(selectOutlineParts("jinja", "json"), { jinja: true, standard: false });
   assert.deepEqual(selectOutlineParts("target", "json"), { jinja: false, standard: true });
   for (const mode of ["all", "jinja", "target"] as const) {
      assert.deepEqual(selectOutlineParts(mode, "text"), { jinja: true, standard: false });
   }
   for (const target of ["html", "xml", "yaml"] as const) {
      assert.deepEqual(selectOutlineParts("all", target), { jinja: true, standard: true });
   }
});

test("merges Jinja and render target symbols into one tree by range", () => {
   // A JSON object that contains a for block that contains a JSON member, and a macro on its own.
   const merged = mergeByContainment([
      ranged("json:root", 0, 100),
      ranged("jinja:for", 10, 60),
      ranged("json:item", 20, 50),
      ranged("jinja:macro", 120, 150),
      ranged("json:key", 70, 90),
   ]);
   assert.deepEqual(render(merged), ["json:root(jinja:for(json:item) json:key)", "jinja:macro"]);
});

test("merges symbols with equal ranges in input order and tolerates partial overlaps", () => {
   assert.deepEqual(render(mergeByContainment([ranged("child", 0, 10), ranged("parent", 0, 10)])), ["child(parent)"]);
   assert.deepEqual(render(mergeByContainment([ranged("outer", 0, 100), ranged("child", 0, 10), ranged("again", 0, 10)])), [
      "outer(child(again))",
   ]);

   // The Jinja block starts inside the JSON value and ends after it: it nests in the smallest symbol that contains it.
   const merged = mergeByContainment([ranged("json:a", 0, 50), ranged("json:b", 10, 30), ranged("jinja:if", 20, 60)]);
   assert.deepEqual(render(merged), ["json:a(json:b)", "jinja:if"]);
});

test("masks Jinja syntax with filler of the same length and line breaks", () => {
   const source = ['{"a": {{ x }}, {% if y %}"b": "{{ z }}"{% endif %}', "{# multi", "line #}{{q}} {{", "w }}}"].join("\n");
   const masked = maskJinja(source);

   assert.equal(masked.length, source.length);
   assert.deepEqual(
      masked.split("\n").map((line) => line.length),
      source.split("\n").map((line) => line.length),
   );
   assert.equal(masked.split("\n")[0], `{"a": null   ,           "b": "null   "${" ".repeat("{% endif %}".length)}`);
   assert.equal(masked.split("\n")[1].trim(), "");
   assert.equal(masked.split("\n")[2], "       null    ");
   assert.equal(masked.split("\n")[3], "    }");
   assert.doesNotThrow(() => JSON.parse(maskJinja('{"a": {{ x }}, "b": "{{ y }}"}')));
   assert.equal(maskJinja('{"a": {{ x }}, "b": "{{ y }}"}', "word"), '{"a": _______, "b": "_______"}');
   assert.equal(maskJinja("{% raw %}{{ kept }}{% endraw %}").trim(), "{{ kept }}");
   assert.equal(maskJinja("plain {{ open"), "plain " + " ".repeat("{{ open".length));
});

test("treats a stand-alone render target directive as a comment, and leaves other comments alone", () => {
   const standalone = '{# target: json #}\n{"a": {{ x }}}';
   assert.equal(maskJinja(standalone).trim(), '{"a": null   }');
   assert.deepEqual(parseTemplate(standalone).problems, []);

   // A comment that merely contains braces still ends at its first "#}".
   assert.equal(maskJinja("{# a #}}x").trimStart(), "}x");
   assert.equal(maskJinja("{# {{ not a directive #}} tail").trimStart(), "} tail");
});

test("returns fold start lines for the Jinja, render target and combined scopes", () => {
   const source = [
      "{",
      '   "items": [',
      "      {% for i in items %}",
      "      {",
      '         "id": {{ i }}',
      "      }",
      "      {% endfor %}",
      "   ]",
      "}",
   ].join("\n");

   assert.deepEqual(getFoldStartLines(source, "jinja"), [2]);
   assert.deepEqual(getFoldStartLines(source, "target"), [0, 1, 3]);
   assert.deepEqual(getFoldStartLines(source, "all"), [0, 1, 2, 3]);
});

test("contributes the outline mode and fold scope commands to the Outline view toolbar", () => {
   const manifest = JSON.parse(readFileSync("package.json", "utf8"));
   const commands: string[] = manifest.contributes.commands.map((command: { command: string }) => command.command);
   const toolbar: Array<{ command?: string; submenu?: string; when: string }> = manifest.contributes.menus["view/title"];

   // One submenu per mode, so the toolbar button's tooltip names the current mode. Each
   // offers the commands that switch to the other two modes.
   const modes = [
      ["all", "Jinja and Render Target", ["showJinja", "showTarget"]],
      ["jinja", "Jinja Only", ["showAll", "showTarget"]],
      ["target", "Render Target Only", ["showAll", "showJinja"]],
   ] as const;
   const submenus: Array<{ id: string; label: string }> = manifest.contributes.submenus;
   for (const [mode, label, switchTo] of modes) {
      const id = `jinjaTools.outlineMode.${mode}`;
      assert.equal(submenus.find((item) => item.id === id)?.label, `Current View: ${label}`);

      const entry = toolbar.find((item) => item.submenu === id);
      assert.equal(entry?.when, `view == outline && jinjaTools.outline.active && jinjaTools.outlineMode == ${mode}`);

      const items: Array<{ command: string }> = manifest.contributes.menus[id];
      assert.deepEqual(
         items.map((item) => item.command),
         switchTo.map((name) => `jinjaTools.outline.${name}`),
      );
      for (const item of items) {
         assert.ok(commands.includes(item.command));
      }
   }

   const submenu = toolbar.find((item) => item.submenu === "jinjaTools.outlineFolding");
   assert.match(submenu?.when ?? "", /^view == outline && jinjaTools\.outline\.active/);

   const folding: Array<{ command: string }> = manifest.contributes.menus["jinjaTools.outlineFolding"];
   assert.deepEqual(
      folding.map((item) => item.command),
      [
         "jinjaTools.outline.collapseAll",
         "jinjaTools.outline.expandAll",
         "jinjaTools.outline.collapseJinja",
         "jinjaTools.outline.expandJinja",
         "jinjaTools.outline.collapseTarget",
         "jinjaTools.outline.expandTarget",
      ],
   );
   for (const item of folding) {
      assert.ok(commands.includes(item.command));
   }
});

type Origin = "jinja" | "target";

function origin(kind: Origin, ...children: RangedNode<{ origin: Origin }>[]): RangedNode<{ origin: Origin }> {
   return { start: 0, end: 0, value: { origin: kind }, children };
}

test("plans the key presses that expand or collapse only the Jinja or only the render target items", () => {
   // jinja( target( jinja ) )  target( target )
   const tree = [origin("jinja", origin("target", origin("jinja"))), origin("target", origin("target"))];

   // Everything that has children is opened, row by row; collapsing everything needs no walk.
   assert.deepEqual(planOutlineExpansion(tree, "all", true), ["expand", "down", "expand", "down", "down", "expand", "down"]);
   assert.deepEqual(planOutlineExpansion(tree, "all", false), []);

   // Jinja items open, and so do the target items that contain Jinja ones, but not target items that hold only target items.
   assert.deepEqual(planOutlineExpansion(tree, "jinja", true), ["expand", "down", "expand", "down", "down"]);
   assert.deepEqual(planOutlineExpansion(tree, "target", true), ["expand", "down", "expand", "down", "down", "expand", "down"]);

   // Collapsing a scope leaves everything else open and its own items closed, hiding what they contain.
   assert.deepEqual(planOutlineExpansion(tree, "jinja", false), ["down", "expand", "down"]);
   assert.deepEqual(planOutlineExpansion(tree, "target", false), ["expand", "down", "down"]);
   assert.deepEqual(planOutlineExpansion([], "jinja", true), []);
});

test("hides items of hidden kinds and moves their visible children up", () => {
   const node = (name: string, ...children: RangedNode<string>[]): RangedNode<string> => ({ start: 0, end: 0, value: name, children });
   const tree = [node("a", node("hidden", node("b"), node("hidden", node("c"))), node("d")), node("hidden", node("e"))];

   assert.deepEqual(render(hideItems(tree, (item) => item.value === "hidden")), ["a(b c d)", "e"]);
   assert.deepEqual(render(hideItems(tree, () => false)), render(tree));
});
