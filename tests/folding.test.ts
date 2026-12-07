import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getFoldRanges } from "../src/folding";

function ranges(...lines: string[]): string[] {
   return getFoldRanges(lines.join("\n")).map((range) => `${range.start}-${range.end}${range.kind === "comment" ? "c" : ""}`);
}

test("folds Jinja blocks between the block tag and its end tag, keeping both tags visible", () => {
   assert.deepEqual(
      ranges(
         "{% if ready %}",
         "{% for item in items %}",
         "{{ item }}",
         "{% endfor %}",
         "{% endif %}",
      ),
      ["0-3", "1-2"],
   );
});

test("splits if and for blocks into one range per elif and else branch", () => {
   assert.deepEqual(
      ranges(
         "{% if a %}",
         "one",
         "{% elif b %}",
         "two",
         "{% else %}",
         "three",
         "{% endif %}",
         "{% for x in y %}",
         "body",
         "{% else %}",
         "empty",
         "{% endfor %}",
      ),
      ["0-1", "2-3", "4-5", "7-8", "9-10"],
   );
});

test("folds macro, call, block, filter, with, autoescape, trans and block set, but not inline set", () => {
   const template = [
      "{% macro m() %}", "a", "{% endmacro %}",
      "{% call m() %}", "b", "{% endcall %}",
      "{% block content %}", "c", "{% endblock content %}",
      "{% filter upper %}", "d", "{% endfilter %}",
      "{% with x = 1 %}", "e", "{% endwith %}",
      "{% autoescape true %}", "f", "{% endautoescape %}",
      "{% trans %}", "g", "{% endtrans %}",
      "{% set captured %}", "h", "{% endset %}",
      "{% set inline = 1 %}", "after",
   ];
   assert.deepEqual(ranges(...template), ["0-1", "3-4", "6-7", "9-10", "12-13", "15-16", "18-19", "21-22"]);
});

test("folds a statement, expression, or comment that spans several lines", () => {
   assert.deepEqual(
      ranges(
         "{% set _ = pkg_folders.append(file._dir|pathprefix|",
         "                    repath(pkg._abspath, folder)|unixpath",
         "                    ) %}",
         "{{ a |",
         "   b |",
         "   c }}",
         "{# first",
         "   second",
         "   third #}",
      ),
      ["0-1", "3-5", "6-8c"],
   );
});

test("keeps a block that starts after a multi-line opening tag", () => {
   assert.deepEqual(
      ranges(
         "{% if a and",
         "      b %}",
         "body",
         "more",
         "{% endif %}",
      ),
      ["1-3"],
   );
});

test("ignores Jinja inside raw blocks and unmatched end tags", () => {
   assert.deepEqual(
      ranges(
         "{% raw %}",
         "{% if never %}",
         "x",
         "{% endraw %}",
         "{% endif %}",
         "{% if open %}",
         "unclosed",
      ),
      ["0-2"],
   );
});

test("folds indentation outside Jinja tags and prefers Jinja ranges on a shared start line", () => {
   assert.deepEqual(
      ranges(
         "<ul>",
         "   {% if a %}",
         "   <li>{{ a }}</li>",
         "   {% endif %}",
         "</ul>",
         "{",
         "   \"key\": 1",
         "}",
      ),
      ["0-3", "1-2", "5-6"],
   );
});

test("Jinja-only ranges are exactly the Jinja ranges of the full result and leave HTML and JSON alone", () => {
   const template = [
      "<ul>",
      "   {% if a %}",
      "   <li>{{ a }}</li>",
      "   {% endif %}",
      "</ul>",
      "{",
      "   \"key\": {% if b %}1{% else %}",
      "      2",
      "   {% endif %}",
      "}",
      "{# note",
      "   more #}",
   ].join("\n");

   const jinjaOnly = getFoldRanges(template, false);
   assert.deepEqual(jinjaOnly.map((range) => `${range.start}-${range.end}`), ["1-2", "6-7", "10-11"]);

   const full = getFoldRanges(template);
   assert.ok(full.length > jinjaOnly.length, "indentation ranges are still provided for normal folding");
   for (const range of jinjaOnly) {
      assert.ok(full.some((other) => other.start === range.start && other.end === range.end && other.kind === range.kind));
   }
});

test("registers fold-all and unfold-all in the editor toolbar and context menu", () => {
   const manifest = JSON.parse(readFileSync("package.json", "utf8"));
   const commands = manifest.contributes.commands.map((command: { command: string }) => command.command);

   for (const id of ["jinjaTools.foldAll", "jinjaTools.unfoldAll"]) {
      assert.ok(commands.includes(id));
      for (const menu of ["editor/title", "editor/context"]) {
         const entry = manifest.contributes.menus[menu].find((item: { command: string }) => item.command === id);
         assert.equal(entry?.when, "editorLangId == jinja", `${id} in ${menu}`);
      }
      const toolbar = manifest.contributes.menus["editor/title"].find((item: { command: string }) => item.command === id);
      assert.match(toolbar.group, /^navigation/);
   }
});
