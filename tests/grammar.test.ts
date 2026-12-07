import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { INITIAL, Registry, parseRawGrammar } from "vscode-textmate";
import { OnigScanner, OnigString, loadWASM } from "vscode-oniguruma";

interface Token {
   text: string;
   scopes: string[];
}

const registry = (async () => {
   const wasm = readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm"));
   await loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer);
   return new Registry({
      onigLib: Promise.resolve({
         createOnigScanner: (sources: string[]) => new OnigScanner(sources),
         createOnigString: (text: string) => new OnigString(text),
      }),
      loadGrammar: async (scope) =>
         scope === "source.jinja"
            ? parseRawGrammar(readFileSync("src/jinja.tmLanguage.json", "utf8"), "jinja.tmLanguage.json")
            : null,
   });
})();

/** Tokenizes Jinja source line by line with the extension's grammar. */
async function tokenize(source: string): Promise<Token[]> {
   const grammar = await (await registry).loadGrammar("source.jinja");
   assert.ok(grammar, "the Jinja grammar loads");

   const tokens: Token[] = [];
   let state = INITIAL;
   for (const line of source.split("\n")) {
      const result = grammar.tokenizeLine(line, state);
      state = result.ruleStack;
      for (const token of result.tokens) {
         const text = line.slice(token.startIndex, token.endIndex);
         if (text.trim()) {
            tokens.push({ text: text.trim(), scopes: token.scopes.filter((scope) => scope !== "source.jinja") });
         }
      }
   }
   return tokens;
}

/** The scope assigned to a token, ignoring the enclosing meta scope, or undefined when no token has that text. */
function scopeOf(tokens: readonly Token[], text: string, occurrence = 0): string | undefined {
   const token = tokens.filter((candidate) => candidate.text === text)[occurrence];
   return token?.scopes[token.scopes.length - 1];
}

/** True when a TextMate rule selector such as `entity.other.jinja.delimiter` matches a scope name. */
function selectorMatches(selector: string, scope: string): boolean {
   return scope === selector || scope.startsWith(`${selector}.`);
}

test("colours every delimiter with its whitespace marker as one yellow token, wherever it appears", async () => {
   const manifest = JSON.parse(readFileSync("package.json", "utf8"));
   const [rule] = manifest.contributes.configurationDefaults["editor.tokenColorCustomizations"].textMateRules;
   assert.equal(rule.settings.foreground, "#FFD700");

   const source = [
      "{%- if x -%}{%+ endif +%}{% set a = 1 %}",
      "{{ a }}{{- b -}}{{ c }}",
      "{#- note -#}{# note #}",
      "{%- raw -%}{{ kept }}{%+ endraw +%}",
      '{"a": {"b": [{% for i in l %}{{ i }}{% endfor %}]}}',
   ].join("\n");
   const tokens = await tokenize(source);

   const delimiters = tokens.filter((token) => /^(\{[%{#][-+]?|[-+]?[%}#]\})$/.test(token.text));
   assert.deepEqual(
      delimiters.map((token) => token.text).slice(0, 10),
      ["{%-", "-%}", "{%+", "+%}", "{%", "%}", "{{", "}}", "{{-", "-}}"],
   );
   // Every delimiter of the source is a token; `{{ kept }}` inside the raw block is comment text, not a delimiter.
   assert.equal(delimiters.length, 26);

   for (const token of delimiters) {
      const scope = token.scopes[token.scopes.length - 1];
      // Better Jinja's scope names, one per kind of delimiter, and the innermost scope is the one the colour rule targets.
      assert.match(scope, /^(entity\.other\.jinja\.delimiter\.(tag|comment)|variable\.entity\.other\.jinja\.delimiter)$/, token.text);
      // Comment delimiters keep the comment colour, so the delimiter rule does not apply to them.
      assert.equal(
         rule.scope.some((selector: string) => selectorMatches(selector, scope)),
         !scope.endsWith(".comment"),
         `${token.text} is coloured by the delimiter rule only when it is not a comment delimiter`,
      );
   }

   // The marker is part of the token, not a token of its own.
   assert.equal(scopeOf(tokens, "{%-"), "entity.other.jinja.delimiter.tag");
   assert.equal(scopeOf(tokens, "-%}"), "entity.other.jinja.delimiter.tag");
   assert.equal(scopeOf(tokens, "{{-"), "variable.entity.other.jinja.delimiter");
   assert.equal(scopeOf(tokens, "-}}"), "variable.entity.other.jinja.delimiter");
   assert.equal(scopeOf(tokens, "{#-"), "entity.other.jinja.delimiter.comment");
   assert.equal(scopeOf(tokens, "-#}"), "entity.other.jinja.delimiter.comment");
   assert.equal(scopeOf(tokens, "-"), undefined);
   assert.equal(scopeOf(tokens, "+"), undefined);

   assert.equal(scopeOf(tokens, "if"), "keyword.control.jinja");
   assert.equal(scopeOf(tokens, "endif"), "keyword.control.jinja");
   assert.equal(scopeOf(tokens, "x"), "variable.other.jinja");
   assert.equal(scopeOf(tokens, "b"), "variable.other.jinja");
   assert.equal(scopeOf(tokens, "note"), "comment.block.jinja");

   // A minus inside an expression is an operator, not a whitespace marker, and `+` is only a marker in statements.
   const arithmetic = await tokenize("{{ a - b }}{% set c = 1 - 2 %}{{+ d }}");
   assert.equal(scopeOf(arithmetic, "-", 0), "keyword.operator.arithmetic.jinja");
   assert.equal(scopeOf(arithmetic, "-", 1), "keyword.operator.arithmetic.jinja");
   assert.equal(scopeOf(arithmetic, "+"), "keyword.operator.arithmetic.jinja");
});

test("colours only the first word of a statement as its keyword", async () => {
   const tokens = await tokenize("{% set total = items|length if ready else 0 %}");

   assert.equal(scopeOf(tokens, "set"), "keyword.control.jinja");
   assert.equal(scopeOf(tokens, "total"), "variable.other.jinja");
   assert.equal(scopeOf(tokens, "="), "keyword.operator.assignment.jinja");
   assert.equal(scopeOf(tokens, "if"), "keyword.control.jinja");
   assert.equal(scopeOf(tokens, "else"), "keyword.control.jinja");

   const loop = await tokenize("{% for item in items recursive %}{% from 'a' import b %}");
   for (const keyword of ["for", "in", "recursive", "from", "import"]) {
      assert.equal(scopeOf(loop, keyword), "keyword.control.jinja", keyword);
   }
});

test("colours filters after a pipe, with or without spaces and across line breaks", async () => {
   const tokens = await tokenize("{{ a|upper }}{{ b | userfilter0(1) }}{{ c |\n   repath('x')\n   |\n   unixpath }}");

   for (const filter of ["upper", "userfilter0", "repath", "unixpath"]) {
      assert.equal(scopeOf(tokens, filter), "variable.other.jinja.filter", filter);
   }
   assert.equal(scopeOf(tokens, "|"), "punctuation.other.jinja");
   assert.equal(scopeOf(tokens, "a"), "variable.other.jinja");
});

test("colours tests, attributes, loop variables, block names and filter blocks", async () => {
   const tokens = await tokenize("{% if x is divisibleby 3 and y is not defined %}{{ user.name }}{{ loop.index }}{% block content %}{% filter upper %}");

   assert.equal(scopeOf(tokens, "is"), "keyword.control.jinja");
   assert.equal(scopeOf(tokens, "divisibleby"), "variable.other.jinja.test");
   assert.equal(scopeOf(tokens, "defined"), "variable.other.jinja.test");
   assert.equal(scopeOf(tokens, "not"), "keyword.control.jinja");
   assert.equal(scopeOf(tokens, "name"), "variable.other.jinja.attribute");
   assert.equal(scopeOf(tokens, "loop"), "variable.language.jinja");
   assert.equal(scopeOf(tokens, "index"), "variable.language.jinja");
   assert.equal(scopeOf(tokens, "content"), "variable.other.jinja.block");
   assert.equal(scopeOf(tokens, "upper"), "variable.other.jinja.filter");
});

test("colours loop.last and the other loop variables as one language construct, wherever they appear", async () => {
   // Statement, conditional expression, filter chain, call and nested brackets.
   const source = [
      "{% if not loop.last %},{% endif %}",
      '{{ "," if loop.first }}',
      "{{ loop.index0 | string }}{{ loop.revindex }}{{ loop.length }}{{ loop.depth0 }}",
      '{{ loop.cycle("a", "b") }}{{ loop.changed(x) }}{{ items[loop.index] }}',
      "{% set p = [80] if loop.first else [loop.previtem, loop.nextitem] %}",
   ].join("\n");
   const tokens = await tokenize(source);

   for (const attribute of ["last", "first", "index0", "revindex", "length", "depth0", "cycle", "changed", "index", "previtem", "nextitem"]) {
      assert.equal(scopeOf(tokens, attribute), "variable.language.jinja", `loop.${attribute}`);
   }
   for (let occurrence = 0; occurrence < tokens.filter((token) => token.text === "loop").length; occurrence += 1) {
      assert.equal(scopeOf(tokens, "loop", occurrence), "variable.language.jinja", `loop #${occurrence}`);
   }
   assert.equal(scopeOf(tokens, "."), "punctuation.other.jinja");

   // Only real loop variables, and only on `loop` itself, are language variables.
   const others = await tokenize("{{ user.last }}{{ obj.loop.last }}{{ loop.unknown }}{{ loop(items) }}{{ looped.last }}{{ loop }}");
   assert.equal(scopeOf(others, "last", 0), "variable.other.jinja.attribute");
   assert.equal(scopeOf(others, "loop", 0), "variable.other.jinja.attribute");
   assert.equal(scopeOf(others, "last", 1), "variable.other.jinja.attribute");
   assert.equal(scopeOf(others, "unknown"), "variable.other.jinja.attribute");
   assert.equal(scopeOf(others, "loop", 1), "variable.language.jinja");
   assert.equal(scopeOf(others, "looped"), "variable.other.jinja");
   assert.equal(scopeOf(others, "last", 2), "variable.other.jinja.attribute");
});

test("colours literals, strings, operators and brackets", async () => {
   const tokens = await tokenize("{{ f(a, 'x')[0] + 1 == none and true != false }}");

   assert.equal(scopeOf(tokens, "none"), "constant.language.jinja");
   assert.equal(scopeOf(tokens, "true"), "constant.language.jinja");
   assert.equal(scopeOf(tokens, "+"), "keyword.operator.arithmetic.jinja");
   assert.equal(scopeOf(tokens, "=="), "keyword.operator.comparison.jinja");
   assert.equal(scopeOf(tokens, "!="), "keyword.operator.comparison.jinja");
   assert.equal(scopeOf(tokens, "and"), "keyword.control.jinja");
   assert.equal(scopeOf(tokens, "("), "punctuation.other.jinja");
   assert.equal(scopeOf(tokens, "["), "punctuation.other.jinja");
   assert.equal(scopeOf(tokens, "x"), "string.quoted.single.jinja");
   assert.equal(scopeOf(tokens, "'", 0), "punctuation.definition.string.begin.jinja");
   assert.equal(scopeOf(tokens, "f"), "variable.other.jinja");
});

test("colours comments, including nested ones and the render target directive", async () => {
   const simple = await tokenize("{# note #}{#- trimmed -#}");
   // The delimiters, with their marker, are coloured like every other delimiter; the text between them is a comment.
   for (const delimiter of ["{#", "#}", "{#-", "-#}"]) {
      assert.equal(scopeOf(simple, delimiter), "entity.other.jinja.delimiter.comment", delimiter);
   }
   assert.equal(scopeOf(simple, "note"), "comment.block.jinja");
   assert.equal(scopeOf(simple, "trimmed"), "comment.block.jinja");
   assert.ok(simple.every((token) => token.scopes.includes("comment.block.jinja")));

   const nested = await tokenize("{#\n   {# inner #}\n#}\n{{ after }}");
   assert.ok(nested.slice(0, -3).every((token) => token.scopes.includes("comment.block.jinja")), "everything up to the closing #} is comment");
   assert.equal(scopeOf(nested, "after"), "variable.other.jinja");

   const directive = await tokenize("{# TARGET: JSON #}\n{{ x }}");
   assert.equal(scopeOf(directive, "TARGET: JSON"), "comment.block.jinja");
   assert.equal(scopeOf(directive, "x"), "variable.other.jinja");
});

test("colours the content of raw blocks as a comment", async () => {
   const tokens = await tokenize("{%- raw -%}{{ kept }}{%+ endraw +%}{{ x }}");

   for (const delimiter of ["{%-", "-%}", "{%+", "+%}"]) {
      assert.equal(scopeOf(tokens, delimiter), "entity.other.jinja.delimiter.tag", delimiter);
   }
   assert.equal(scopeOf(tokens, "raw"), "keyword.control.jinja");
   assert.equal(scopeOf(tokens, "{{ kept }}"), "comment.block.jinja.raw");
   assert.equal(scopeOf(tokens, "x"), "variable.other.jinja");
});

test("colours the multi-line statements of a real workspace template without losing the delimiters", async () => {
   const tokens = await tokenize(
      [
         "{%    set umake_list =",
         "         (umake if (umake is iterable and umake is not string)",
         "                else ([umake] if (umake is string) else [])) %}",
         "{%-   for pkg in pkg_list %}",
      ].join("\n"),
   );

   assert.equal(scopeOf(tokens, "{%"), "entity.other.jinja.delimiter.tag");
   assert.equal(scopeOf(tokens, "%}"), "entity.other.jinja.delimiter.tag");
   assert.equal(scopeOf(tokens, "{%-"), "entity.other.jinja.delimiter.tag");
   assert.equal(scopeOf(tokens, "set"), "keyword.control.jinja");
   assert.equal(scopeOf(tokens, "iterable"), "variable.other.jinja.test");
   assert.equal(scopeOf(tokens, "for"), "keyword.control.jinja");
});
