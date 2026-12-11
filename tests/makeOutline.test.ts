import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildMakeOutline } from "../src/makeOutline";
import { maskJinja } from "../src/jinjaParser";
import { mergeByContainment } from "../src/outline";

function renderTree(symbols: ReturnType<typeof buildMakeOutline>): string[] {
   const tree = mergeByContainment(symbols.map((symbol) => ({ start: symbol.start, end: symbol.end, value: symbol, children: [] as never[] })));
   const render = (nodes: typeof tree): string[] =>
      nodes.map((node) => {
         const label = `${node.value.kind}:${node.value.name}`;
         return node.children.length > 0 ? `${label}(${render(node.children).join(" ")})` : label;
      });
   return render(tree);
}

/** Renders the outline of plain makefile text as nested `kind:name(children)` strings. */
function outline(source: string): string[] {
   return renderTree(buildMakeOutline(source));
}

function templateOutline(source: string): string[] {
   return renderTree(buildMakeOutline(maskJinja(source, "word"), source));
}

test("outlines rules, variables, includes and special targets of a makefile", () => {
   const source = [
      "# a comment",
      "CC := gcc",
      "CFLAGS ?= -O2 -Wall",
      "export PATH += :/opt",
      "-include deps.mk",
      ".PHONY: all clean",
      "all: app",
      "\t$(CC) -o app main.o",
      "",
      "%.o: %.c",
      "\t$(CC) -c $< -o $@",
      "clean::",
      "\trm -f *.o",
      "vpath %.c src",
   ].join("\n");
   assert.deepEqual(outline(source), [
      "variable:CC",
      "variable:CFLAGS",
      "variable:PATH",
      "include:-include deps.mk",
      "directive:.PHONY",
      "rule:all",
      "rule:%.o",
      "rule:clean",
      "directive:vpath %.c src",
   ]);

   const symbols = buildMakeOutline(source);
   assert.equal(symbols[1].detail, "?= -O2 -Wall");
   assert.equal(symbols[2].detail, "export += :/opt");
   assert.equal(symbols[5].detail, "app");
   assert.equal(source.slice(symbols[5].start, symbols[5].end), "all: app\n\t$(CC) -o app main.o");
   assert.equal(source.slice(symbols[5].selectionStart, symbols[5].selectionEnd), "all");
});

test("does not mistake colons and equals signs inside references and comments for rules", () => {
   assert.deepEqual(
      outline("OBJS = $(SRCS:.c=.o) # not: a rule\nVAL := $(shell echo a:b)\nlib/%.a: $(OBJS)\n\tar r $@ $^\n"),
      ["variable:OBJS", "variable:VAL", "rule:lib/%.a"],
   );
});

test("joins continued lines and nests conditionals with their branches", () => {
   const source = [
      "SRCS = a.c \\",
      "   b.c",
      "ifeq ($(OS),Windows_NT)",
      "EXE := .exe",
      "else ifdef UNIX",
      "EXE :=",
      "else",
      "EXE := .out",
      "endif",
      "all: app$(EXE)",
   ].join("\n");
   assert.deepEqual(outline(source), [
      "variable:SRCS",
      "conditional:ifeq ($(OS),Windows_NT)(variable:EXE conditional:else ifdef UNIX(variable:EXE) conditional:else(variable:EXE))",
      "rule:all",
   ]);
   assert.equal(buildMakeOutline(source)[0].detail, "= a.c b.c");
});

test("skips define bodies, including nested defines, and lists the defined variable", () => {
   const source = "define RULE\nfoo: bar\n\tbaz\ndefine INNER\nx = y\nendef\nendef\nafter: x\n";
   assert.deepEqual(outline(source), ["define:RULE", "rule:after"]);
});

test("outlines a template with its Jinja syntax blanked and keeps Jinja expressions in names", () => {
   const source = [
      "{#target:make#}",
      "{% if glb.opt %}",
      "{{pkg._name}}_{{file._name}}_CC_OPT_FILE := $({{pkg._name}}_CC_OPT_FILE)",
      "$({{pkg._name}}_OPT_FILE):",
      "{{mac.TAB()}}$(Q)echo a:b>>\"$(F)\"",
      "{% for def in defs %}",
      "{{mac.TAB()}}$(Q)echo {{def}}",
      "{% endfor %}",
      "{% endif %}",
      "{{ name }}",
      "all: {{ deps }}",
   ].join("\n");
   const symbols = buildMakeOutline(maskJinja(source, "word"), source);
   assert.deepEqual(renderTree(symbols), [
      "variable:{{pkg._name}}_{{file._name}}_CC_OPT_FILE",
      "rule:$({{pkg._name}}_OPT_FILE)",
      "rule:all",
   ]);
   assert.match(source.slice(symbols[1].start, symbols[1].end), /echo \{\{def\}\}$/);
});

test("outlines the sample template", () => {
   const source = readFileSync("test-files/_emgen/makefile_c_file_section.jinja", "utf8");
   const names = templateOutline(source);
   assert.ok(names.length > 5);
   assert.ok(names.some((name) => name.startsWith("rule:$(")));
   assert.ok(names.some((name) => name.startsWith("variable:{{pkg._name}}_{{file._name}}_CC_OPT_FILE")));
});
