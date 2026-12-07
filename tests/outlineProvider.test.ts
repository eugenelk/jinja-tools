import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";

class TestUri {
   constructor(readonly path: string, readonly scheme = "file", readonly query = "") {}

   toString(): string {
      return `${this.scheme}:${this.path}?${this.query}`;
   }
}

class TestRange {
   constructor(readonly start: number, readonly end: number) {}
}

class TestSymbol {
   children: TestSymbol[] = [];

   constructor(
      readonly name: string,
      readonly detail: string,
      readonly kind: number,
      readonly range: TestRange,
      readonly selectionRange: TestRange,
   ) {}
}

interface TestDocument {
   uri: TestUri;
   languageId: string;
   version: number;
   getText(): string;
   positionAt(offset: number): number;
   offsetAt(position: number): number;
}

interface TestSymbolProvider {
   provideDocumentSymbols(document: TestDocument): Promise<TestSymbol[]>;
}

let symbolProvider: TestSymbolProvider | undefined;
let contentProvider: { provideTextDocumentContent(uri: TestUri): string } | undefined;
const queriedUris: TestUri[] = [];
const commandHandlers = new Map<string, () => unknown>();
const executedCommands: string[] = [];
const shownMessages: string[] = [];
let unsupportedCommands = false;
const settings = new Map<string, unknown>();
const disposable = { dispose: (): void => {} };
// The order of vscode.SymbolKind.
const symbolKinds = Object.fromEntries([
   "File", "Module", "Namespace", "Package", "Class", "Method", "Property", "Field", "Constructor",
   "Enum", "Interface", "Function", "Variable", "Constant", "String", "Number", "Boolean", "Array",
   "Object", "Key", "Null", "EnumMember", "Struct", "Event", "Operator", "TypeParameter",
].map((name, index) => [name, index]));

const vscode = {
   SymbolKind: symbolKinds,
   Range: TestRange,
   DocumentSymbol: TestSymbol,
   Uri: {
      from: (parts: { path: string; scheme: string; query?: string }): TestUri =>
         new TestUri(parts.path, parts.scheme, parts.query),
   },
   commands: {
      registerCommand: (command: string, handler: () => unknown) => {
         commandHandlers.set(command, handler);
         return disposable;
      },
      executeCommand: async (command: string, ...args: unknown[]): Promise<TestSymbol[] | undefined> => {
         if (unsupportedCommands) {
            throw new Error(`command '${command}' not found`);
         }
         if (command !== "vscode.executeDocumentSymbolProvider") {
            executedCommands.push(command);
            return undefined;
         }
         const uri = args[0];
         assert.ok(uri instanceof TestUri);
         queriedUris.push(uri);
         const range = new TestRange(0, 1);
         return [new TestSymbol("built-in", "", symbolKinds.Object, range, range)];
      },
   },
   workspace: {
      registerTextDocumentContentProvider: (
         _scheme: string,
         provider: { provideTextDocumentContent(uri: TestUri): string },
      ) => {
         contentProvider = provider;
         return disposable;
      },
      onDidCloseTextDocument: () => disposable,
      onDidChangeConfiguration: () => disposable,
      getConfiguration: () => ({
         get: <T>(name: string, fallback: T): T => (settings.has(name) ? (settings.get(name) as T) : fallback),
      }),
   },
   window: {
      activeTextEditor: undefined as { document: TestDocument } | undefined,
      onDidChangeActiveTextEditor: () => disposable,
      showInformationMessage: async (message: string): Promise<undefined> => {
         shownMessages.push(message);
         return undefined;
      },
   },
   languages: {
      registerDocumentSymbolProvider: (_selector: string, provider: TestSymbolProvider) => {
         symbolProvider = provider;
         return disposable;
      },
   },
};

function loadOutlineProvider(): typeof import("../src/outlineProvider") {
   const originalRequire = Module.prototype.require;
   Module.prototype.require = function (this: Module, name: string) {
      return name === "vscode" ? vscode : originalRequire.call(this, name);
   };
   try {
      return require("../src/outlineProvider") as typeof import("../src/outlineProvider");
   } finally {
      Module.prototype.require = originalRequire;
   }
}

function stateGet<T>(key: string): T | undefined;
function stateGet<T>(key: string, fallback: T): T;
function stateGet<T>(_key: string, fallback?: T): T | undefined {
   return fallback;
}

function document(name: string, text: string): TestDocument {
   return {
      uri: new TestUri(`/C:/templates/${name}`),
      languageId: "jinja",
      version: 1,
      getText: () => text,
      positionAt: (offset) => offset,
      offsetAt: (position) => position,
   };
}

test("the registered outline provider uses filename targets and respects directives", async () => {
   const { JinjaOutline } = loadOutlineProvider();
   const outline = new JinjaOutline({
      get: stateGet,
      keys: () => [],
      update: async () => {},
   });

   try {
      assert.ok(symbolProvider);
      assert.ok(contentProvider);
      const provide = symbolProvider.provideDocumentSymbols;
      const json = await provide(document("config.json.jinja", '{% set item = 1 %}\n{"answer": 42}'));
      assert.deepEqual(json.map((symbol) => symbol.name), ["[J] item", "answer"]);
      assert.equal(json[1].kind, symbolKinds.Number);

      for (const name of ["module.h.jinja", "module.c.jinja", "module.cpp.jinja"]) {
         const symbols = await provide(document(name, "int run(void);"));
         assert.deepEqual(symbols.map((symbol) => symbol.name), ["run(void)"], name);
         assert.equal(symbols[0].kind, symbolKinds.Function);
      }

      for (const [name, extension] of [
         ["page.html.jinja", "html"],
         ["schema.xml.jinja", "xml"],
         ["config.yaml.jinja", "yaml"],
         ["config.yml.jinja", "yaml"],
      ]) {
         const text = "key: {{ value }}";
         const symbols = await provide(document(name, text));
         assert.deepEqual(symbols.map((symbol) => symbol.name), ["built-in"], name);
         const uri = queriedUris.at(-1);
         assert.ok(uri, name);
         assert.ok(uri.path.endsWith(`.${extension}`), name);
         const masked = contentProvider.provideTextDocumentContent(uri);
         assert.equal(masked.length, text.length);
         assert.equal(masked.includes("{{"), false);
      }

      const overridden = await provide(document("override.json.jinja", "{# target: c #}\nint run(void);"));
      assert.deepEqual(overridden.map((symbol) => symbol.name), ["run(void)"]);
      const disabled = await provide(document("disabled.json.jinja", '{# target: text #}\n{"answer": 42}'));
      assert.deepEqual(disabled, []);
      const invalid = await provide(document("invalid.json.jinja", '{# target: c-source #}\n{"answer": 42}'));
      assert.deepEqual(invalid, []);
      const unsupported = await provide(document("unknown.foo.jinja", '{"answer": 42}'));
      assert.deepEqual(unsupported, []);
   } finally {
      outline.dispose();
   }
});

test("collapses and expands only the Jinja or render target outline items with the tree's own commands", async () => {
   const { JinjaOutline } = loadOutlineProvider();
   const outline = new JinjaOutline({ get: stateGet, keys: () => [], update: async () => {} });
   const run = async (command: string): Promise<string[]> => {
      executedCommands.length = 0;
      await commandHandlers.get(command)?.();
      return [...executedCommands];
   };
   const prepare = ["outline.focus", "outline.collapse", "list.focusFirst"];

   try {
      // macro( if ) and one JSON member: the macro is open, the if has nothing inside.
      vscode.window.activeTextEditor = {
         document: document("config.json.jinja", '{% macro m() %}{% if a %}x{% endif %}{% endmacro %}\n{"k": 1}'),
      };

      // Everything uses the Outline view's own commands and never folds the editor.
      assert.deepEqual(await run("jinjaTools.outline.collapseAll"), ["outline.collapse"]);
      assert.deepEqual(await run("jinjaTools.outline.expandAll"), ["outline.expand"]);

      assert.deepEqual(await run("jinjaTools.outline.expandJinja"), [...prepare, "list.expand", "list.focusDown", "list.focusDown", "list.focusFirst"]);
      assert.deepEqual(await run("jinjaTools.outline.collapseJinja"), [...prepare, "list.focusDown", "list.focusFirst"]);
      assert.deepEqual(await run("jinjaTools.outline.expandTarget"), [...prepare, "list.focusDown", "list.focusFirst"]);
      assert.deepEqual(await run("jinjaTools.outline.collapseTarget"), [...prepare, "list.expand", "list.focusDown", "list.focusDown", "list.focusFirst"]);
      assert.equal(executedCommands.some((command) => command.toLowerCase().includes("fold")), false);

      // A kind hidden with outline.showFunctions leaves the Outline without the macro, so its child moves up a row.
      settings.set("outline.showFunctions", false);
      assert.deepEqual(await run("jinjaTools.outline.expandJinja"), [...prepare, "list.focusDown", "list.focusFirst"]);
      settings.clear();

      // Only what the Outline shows counts: a Jinja-only outline has the single macro row and no target items.
      await commandHandlers.get("jinjaTools.outline.showJinja")?.();
      assert.deepEqual(await run("jinjaTools.outline.expandTarget"), [...prepare, "list.focusFirst"]);
      await commandHandlers.get("jinjaTools.outline.showAll")?.();

      // Without a Jinja editor, a scoped command does nothing at all.
      vscode.window.activeTextEditor = undefined;
      assert.deepEqual(await run("jinjaTools.outline.expandJinja"), []);
   } finally {
      vscode.window.activeTextEditor = undefined;
      outline.dispose();
   }
});

test("explains that Outline items cannot be collapsed when the editor lacks the workbench commands", async () => {
   const { JinjaOutline } = loadOutlineProvider();
   unsupportedCommands = true;
   try {
      // Without `setContext` and the outline commands, as in Eclipse Theia, nothing may throw.
      const outline = new JinjaOutline({ get: stateGet, keys: () => [], update: async () => {} });
      vscode.window.activeTextEditor = { document: document("config.json.jinja", '{% set a = 1 %}\n{"k": 1}') };
      for (const command of ["collapseAll", "expandJinja"]) {
         shownMessages.length = 0;
         await commandHandlers.get(`jinjaTools.outline.${command}`)?.();
         assert.equal(shownMessages.length, 1, command);
      }
      outline.dispose();
   } finally {
      unsupportedCommands = false;
      vscode.window.activeTextEditor = undefined;
   }
});

test("marks Jinja items with a configurable prefix and leaves render target items alone", async () => {
   const { JinjaOutline } = loadOutlineProvider();
   const outline = new JinjaOutline({ get: stateGet, keys: () => [], update: async () => {} });
   const names = async (): Promise<string[]> => {
      const symbols = await symbolProvider!.provideDocumentSymbols(document("config.json.jinja", '{% set a = 1 %}{% macro m() %}{% endmacro %}\n{"k": 1}'));
      return symbols.map((symbol) => symbol.name);
   };

   try {
      assert.deepEqual(await names(), ["[J] a", "[J] m()", "k"]);

      settings.set("jinjaTools.outline.jinjaMarker", "🟣");
      assert.deepEqual(await names(), ["🟣 a", "🟣 m()", "k"]);

      // An empty or blank marker means no prefix, and no stray space.
      for (const marker of ["", "   "]) {
         settings.set("jinjaTools.outline.jinjaMarker", marker);
         assert.deepEqual(await names(), ["a", "m()", "k"]);
      }
   } finally {
      settings.clear();
      outline.dispose();
   }
});