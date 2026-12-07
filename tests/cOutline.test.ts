import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildCOutline } from "../src/cOutline";
import { maskJinja } from "../src/jinjaParser";
import { mergeByContainment } from "../src/outline";

/** Renders the outline of plain C or C++ source as nested `kind:name(children)` strings. */
function outline(source: string): string[] {
   return renderTree(buildCOutline(source));
}

function renderTree(symbols: ReturnType<typeof buildCOutline>): string[] {
   const tree = mergeByContainment(symbols.map((symbol) => ({ start: symbol.start, end: symbol.end, value: symbol, children: [] as never[] })));
   const render = (nodes: typeof tree): string[] =>
      nodes.map((node) => {
         const label = `${node.value.kind}:${node.value.name}`;
         return node.children.length > 0 ? `${label}(${render(node.children).join(" ")})` : label;
      });
   return render(tree);
}

function templateOutline(source: string): string[] {
   return renderTree(buildCOutline(maskJinja(source, "word"), source));
}

test("outlines macros, typedefs, enums, structs, variables and functions of C source", () => {
   assert.deepEqual(
      outline(`
#include <stdio.h>
#define MAX 8
#define SQR(x) ((x)*(x))
typedef struct config { int a; char *name; } config_t;
typedef enum { RED = 1, GREEN, BLUE } color_t;
typedef int (*callback_t)(int, void *);
static const int limit = 5;
int add(int a, int b);
static inline int mul(int a, int b) { return a * b; }
struct pair { int x, y; };
`),
      [
         "include:#include <stdio.h>",
         "constant:MAX",
         "macro:SQR(x)",
         "struct:config_t(field:a field:name)",
         "enum:color_t(enum-member:RED enum-member:GREEN enum-member:BLUE)",
         "typedef:callback_t",
         "variable:limit",
         "function:add(int a, int b)",
         "function:mul(int a, int b)",
         "struct:pair(field:x field:y)",
      ],
   );
   // Names that share a type are listed one by one, and template arguments are not split at their commas.
   assert.deepEqual(outline("int w, *h = 0, n[4]; std::map<int, int> table;"), ["variable:w", "variable:h", "variable:n", "variable:table"]);
});

test("outlines C++ namespaces, classes, methods, templates and extern blocks", () => {
   assert.deepEqual(
      outline(`
namespace app { class Hub : public Base { public: Hub() = default; ~Hub(); int run(int n) const { return n; } private: int count_; }; }
template <typename T> struct Box { T value; T get() const { return value; } };
extern "C" { void c_api(void); }
int Hub::stop() { return 0; }
enum class Mode : int { Off, On = 2 };
using Id = unsigned;
`),
      [
         "namespace:app(class:Hub(method:Hub() method:~Hub() method:run(int n) field:count_))",
         "struct:Box(field:value method:get())",
         "function:c_api(void)",
         "method:Hub::stop()",
         "enum:Mode(enum-member:Off enum-member:On)",
         "typedef:Id",
      ],
   );
});

test("gives each symbol its range, selecting the name, and shows types as details", () => {
   const source = "static const int limit = 5;\nint add(int a, int b) { return a + b; }";
   const [limit, add] = buildCOutline(source);

   assert.equal(source.slice(limit.start, limit.end), "static const int limit = 5;");
   assert.equal(source.slice(limit.selectionStart, limit.selectionEnd), "limit");
   assert.equal(limit.detail, "static const int");
   assert.equal(source.slice(add.start, add.end), "int add(int a, int b) { return a + b; }");
   assert.equal(source.slice(add.selectionStart, add.selectionEnd), "add");
   assert.equal(add.detail, "int");
});

test("skips comments, strings and function bodies, and never throws", () => {
   assert.deepEqual(
      outline(`
// int hidden(int);
/* struct Hidden { int h; }; */
const char *text = "int fake(void) { }";
void run(void) { if (1) { int inner(void); } }
`),
      ["variable:text", "function:run(void)"],
   );
   assert.doesNotThrow(() => buildCOutline("struct { int a; void (*f)(int"));
   assert.doesNotThrow(() => buildCOutline("}}} ;;; ((( namespace { class { enum {"));
   assert.doesNotThrow(() => buildCOutline("#if A\n#else\n#endif\n#endif\n#elif B\n#if C"));
   assert.deepEqual(outline("int broken(int a"), []);
});

test("lists every preprocessor directive, with #include, #pragma and the #if family", () => {
   assert.deepEqual(
      outline(`
#pragma once
#include "{ not code }" // trailing comment
#  include <vector>
#undef OLD
#error stop here
#line 12
#ifdef X
int a;
#elif defined(Y) && Z > 1
int b;
#else
int c;
#endif
`),
      [
         "directive:#pragma once",
         'include:#include "{ not code }"',
         "include:#include <vector>",
         "directive:#undef OLD",
         "directive:#error stop here",
         "directive:#line 12",
         "conditional:#ifdef X(variable:a conditional:#elif defined(Y) && Z > 1(variable:b) conditional:#else(variable:c))",
      ],
   );
   assert.deepEqual(outline("#pragma pack(push, 1)\n#pragma omp parallel for"), ["directive:#pragma pack(push, 1)", "directive:#pragma omp parallel for"]);
});

test("nests conditionals, pairs #endif across brace scopes and lists directives in bodies", () => {
   assert.deepEqual(
      outline(`
#ifndef GUARD
#define GUARD
#ifdef __cplusplus
extern "C" {
#endif
int f(void);
#ifdef __cplusplus
}
#endif
void g(void) {
#if DEBUG
   log();
#endif
}
#endif
`),
      [
         "conditional:#ifndef GUARD(constant:GUARD conditional:#ifdef __cplusplus function:f(void) conditional:#ifdef __cplusplus function:g(void)(conditional:#if DEBUG))",
      ],
   );

   const source = "#if A\n#if B\nint x;\n#endif\n#endif\n#if C";
   const [outer, inner, variable, unclosed] = buildCOutline(source);
   assert.equal(source.slice(outer.start, outer.end), "#if A\n#if B\nint x;\n#endif\n#endif");
   assert.equal(source.slice(inner.start, inner.end), "#if B\nint x;\n#endif");
   assert.equal(variable.name, "x");
   // An unclosed conditional runs to the end of the text.
   assert.equal(source.slice(unclosed.start, unclosed.end), "#if C");
   assert.equal(source.slice(outer.selectionStart, outer.selectionEnd), "#if A");
});

test("lists every declarator of a typedef with the type it aliases", () => {
   const details = (source: string) =>
      buildCOutline(source).map((symbol) => `${symbol.kind}:${symbol.name}${symbol.detail ? ` [${symbol.detail}]` : ""}`);

   assert.deepEqual(
      details("typedef struct node node_t;\ntypedef unsigned long (*fn_t)(int);\ntypedef int arr_t[4];\ntypedef char *a_t, b_t, *c_t;"),
      ["typedef:node_t [struct node]", "typedef:fn_t [unsigned long (*)(int)]", "typedef:arr_t [int[4]]", "typedef:a_t [char *]", "typedef:b_t [char]", "typedef:c_t [char *]"],
   );
   assert.deepEqual(details("using Id = unsigned;\nusing Fn = void (*)(int);\nusing V = std::vector<int>;"), [
      "typedef:Id [unsigned]",
      "typedef:Fn [void (*)(int)]",
      "typedef:V [std::vector<int>]",
   ]);

   // The first declarator names the type; the others are aliases listed after it, not inside it.
   assert.deepEqual(details("typedef struct node { int v; } node_t, *node_p;"), [
      "struct:node_t [typedef struct node]",
      "field:v [int]",
      "typedef:node_p [struct node *]",
   ]);
   assert.deepEqual(outline("typedef struct node { int v; } node_t, *node_p;"), ["struct:node_t(field:v)", "typedef:node_p"]);
   assert.deepEqual(details("typedef enum { X } a_t, b_t;"), ["enum:a_t [typedef enum]", "enum-member:X", "typedef:b_t [a_t]"]);
   assert.deepEqual(details("typedef struct { int v; } pt_t, *pt_p, pt_a[2];").filter((entry) => entry.startsWith("typedef")), [
      "typedef:pt_p [pt_t *]",
      "typedef:pt_a [pt_t[2]]",
   ]);
});

test("lists enums with their underlying type and keeps variables of an enum type", () => {
   const details = (source: string) =>
      buildCOutline(source).map((symbol) => `${symbol.kind}:${symbol.name}${symbol.detail ? ` [${symbol.detail}]` : ""}`);

   assert.deepEqual(details("enum class E : unsigned char { A = 1 << 2, B };\nenum F : int { Q };\nenum { ANON };"), [
      "enum:E [: unsigned char]",
      "enum-member:A [= 1 << 2]",
      "enum-member:B",
      "enum:F [: int]",
      "enum-member:Q",
      "enum:(anonymous enum)",
      "enum-member:ANON",
   ]);
   assert.deepEqual(details("typedef enum color { R, G } color_t;").slice(0, 1), ["enum:color_t [typedef enum color]"]);

   // `enum color c;` declares a variable, while a forward declaration declares nothing.
   assert.deepEqual(details("enum color c;\nenum color d = R;\nstruct node *head;"), ["variable:c [enum color]", "variable:d [enum color]", "variable:head [struct node *]"]);
   assert.deepEqual(details("enum color;\nenum class K;\nenum class L : int;\nstruct node;"), []);
});

test("names and details come from the original text so Jinja expressions stay readable", () => {
   const template = [
      "#define {{ prefix | upper }}_MAX {{ limit }}",
      "typedef struct {",
      "   {{ f.type }} {{ f.name }};",
      "   {% if extra %}int extra;{% endif %}",
      "} {{ prefix }}_{{ s.name }}_t;",
      "{{ c.prototype(prefix, fn, 'static') }}",
      "{",
      "   return 0;",
      "}",
      "{% for fn in functions %}",
      "int {{ prefix }}_{{ fn.name }}(int a);",
      "{% endfor %}",
   ].join("\n");

   assert.deepEqual(templateOutline(template), [
      "constant:{{ prefix | upper }}_MAX",
      "struct:{{ prefix }}_{{ s.name }}_t({{ f.name }} field:extra)".replace("({{ f.name }} ", "(field:{{ f.name }} "),
      "function:{{ c.prototype(prefix, fn, 'static') }}",
      "function:{{ prefix }}_{{ fn.name }}(int a)",
   ]);
   const [, struct] = buildCOutline(maskJinja(template, "word"), template);
   assert.equal(struct.detail, "typedef struct");
});

test("outlines the sample C and C++ templates", () => {
   const read = (file: string) => readFileSync(`test-files/c-source/${file}`, "utf8");

   // Conditionals such as the include guard wrap their content, so the checks look inside the nesting.
   const header = templateOutline(read("module.h.jinja")).join(" ");
   assert.ok(header.includes("conditional:#ifndef {{ guard }}("), "the include guard wraps the header's declarations");
   assert.ok(header.includes("enum:{{ prefix }}_{{ e.name }}_t(enum-member:"), "the header has its enum");
   assert.ok(header.includes("struct:{{ prefix }}_{{ s.name }}_t(field:"), "the header has its struct");
   assert.ok(header.includes("function:{{ prefix }}_log(const char *format, ...)"), "the header has the logging prototype");
   assert.ok(header.includes("include:#include <{{ header }}>"), "the header lists its includes");

   const source = templateOutline(read("module.c.jinja")).join(" ");
   assert.ok(source.includes("variable:{{ prefix }}_calls"));
   assert.ok(source.includes("function:{{ c.prototype("), "the generated definitions are listed by their expression");
   assert.ok(source.includes("include:#include <stdio.h>"));
   const cpp = templateOutline(read("module.cpp.jinja")).filter((entry) => !/^(include|conditional|directive):/.test(entry));
   assert.equal(cpp.length, 1);
   assert.match(cpp[0], /^namespace:\{\{ ns \}\}\(class:\{\{ cls \}\}\(method:\{\{ cls \}\}\(.*class:Hub\(method:Hub\(\)/);
});
