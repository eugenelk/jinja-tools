import assert from "node:assert/strict";
import test from "node:test";
import { maskJinja } from "../src/jinjaParser";
import { buildJsonOutline } from "../src/jsonOutline";
import { mergeByContainment } from "../src/outline";

function outline(text: string, original = text): string[] {
   const symbols = buildJsonOutline(text, original);
   const tree = mergeByContainment(symbols.map((symbol) => ({ start: symbol.start, end: symbol.end, value: symbol, children: [] as never[] })));
   const render = (nodes: typeof tree): string[] =>
      nodes.map((node) => {
         const label = `${node.value.name}:${node.value.kind}${node.value.detail ? `=${node.value.detail}` : ""}`;
         return node.children.length > 0 ? `${label}(${render(node.children).join(" ")})` : label;
      });
   return render(tree);
}

test("outlines properties and array elements of well-formed JSON with their kinds and values", () => {
   assert.deepEqual(
      outline('{"name": "demo", "n": 3, "ok": true, "none": null, "list": [1, {"deep": []}], "obj": {"a": "b"}}'),
      ['name:string="demo"', "n:number=3", "ok:boolean=true", "none:null=null", "list:array(0:number=1 1:object(deep:array))", 'obj:object(a:string="b")'],
   );
   assert.deepEqual(outline("[1, 2]"), ["0:number=1", "1:number=2"]);
   assert.deepEqual(outline("plain text"), []);
});

test("gives each symbol its own range and selects the key", () => {
   const text = '{ "a": { "b": 1 } }';
   const [a, b] = buildJsonOutline(text);

   assert.equal(text.slice(a.start, a.end), '"a": { "b": 1 }');
   assert.equal(text.slice(a.selectionStart, a.selectionEnd), '"a"');
   assert.equal(text.slice(b.start, b.end), '"b": 1');
});

test("tolerates what statements leave behind once Jinja is ignored", () => {
   const template = [
      "{",
      '   "folders": [',
      "{% for f in folders %}",
      '      {"path": "{{ f.path }}"},',
      "{% endfor %}",
      "   ],",
      '   "a": 1,,',
      '   {% if x %}"b": 2,{% endif %}',
      '   {% if y %}"c": 3{% else %}"c": 4{% endif %}',
      '   "d": {"e": [1, 2,],},',
      "}",
      "]",
   ].join("\n");

   assert.deepEqual(outline(maskJinja(template, "word"), template), [
      'folders:array(0:object(path:string="{{ f.path }}"))',
      "a:number=1",
      "b:number=2",
      "c:number=3",
      "c:number=4",
      "d:object(e:array(0:number=1 1:number=2))",
   ]);
});

test("recovers from unfinished objects, arrays, strings and missing colons", () => {
   assert.deepEqual(outline('{"a": {"b": [1, 2'), ["a:object(b:array(0:number=1 1:number=2))"]);
   assert.deepEqual(outline('{"a" 1, "b": }'), ["a:number=1"]);
   assert.deepEqual(outline('{"a": "unfinished\n"b": 2}'), ['a:string="unfinished', "b:number=2"]);
   assert.deepEqual(outline("} ] , : { \"x\": 1 }"), ["x:number=1"]);
   assert.doesNotThrow(() => buildJsonOutline('{"a": [{"b": "\\'));
});

test("names and previews come from the original text so Jinja expressions stay readable", () => {
   const original = '{"00-{{_name}}": "{{ glb.value }}", "n": {{ count }}}';
   const masked = maskJinja(original, "word");

   assert.deepEqual(outline(masked, original), ['00-{{_name}}:string="{{ glb.value }}"', "n:null={{ count }}"]);
});

test("returns symbols with offsets of the original text", () => {
   const original = '{# c #}{"a": {{ x }}}';
   const [symbol] = buildJsonOutline(maskJinja(original, "word"), original);

   assert.equal(original.slice(symbol.start, symbol.end), '"a": {{ x }}');
});
