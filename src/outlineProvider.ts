import * as vscode from "vscode";
import { CSymbolKind, buildCOutline } from "./cOutline";
import { JsonSymbolKind, buildJsonOutline } from "./jsonOutline";
import { MakeSymbolKind, buildMakeOutline } from "./makeOutline";
import { OutlineKind, OutlineNode, maskJinja, parseTemplate } from "./jinjaParser";
import { OutlineMode, OutlineOrigin, OutlineScope, RangedNode, filterControlFlow, hideItems, mergeByContainment, planOutlineExpansion, selectOutlineParts } from "./outline";
import { RenderTarget, LanguageTarget, findRenderTarget, isCTarget, targetFileExtension } from "./renderTarget";

const targetScheme = "jinja-target";
const modeSetting = "jinjaTools.outline.mode";
const controlFlowSetting = "jinjaTools.outline.controlFlow";
const markerSetting = "jinjaTools.outline.jinjaMarker";
const defaultMarker = "[J]";
const maxVirtualDocuments = 20;

/** What the merged outline needs to know about each symbol. */
interface SymbolValue {
   name: string;
   detail: string;
   kind: vscode.SymbolKind;
   /** Whether the symbol is a Jinja statement or comes from the render target's own outline. */
   origin: OutlineOrigin;
   selectionStart: number;
   selectionEnd: number;
}

/**
 * The outline parts of one document version, built once and combined on request.
 * Switching the outline mode only recombines these; it never parses the template again.
 */
interface OutlineModel {
   version: number;
   target: RenderTarget;
   /** Every Jinja outline node, control flow included. */
   jinja: OutlineNode[];
   /** The render target's own outline, built the first time it is needed. */
   targetSymbols?: Promise<Array<RangedNode<SymbolValue>>>;
}

const jsonSymbolKinds: Record<JsonSymbolKind, vscode.SymbolKind> = {
   object: vscode.SymbolKind.Object,
   array: vscode.SymbolKind.Array,
   string: vscode.SymbolKind.String,
   number: vscode.SymbolKind.Number,
   boolean: vscode.SymbolKind.Boolean,
   null: vscode.SymbolKind.Null,
};

const cSymbolKinds: Record<CSymbolKind, vscode.SymbolKind> = {
   namespace: vscode.SymbolKind.Namespace,
   class: vscode.SymbolKind.Class,
   struct: vscode.SymbolKind.Struct,
   union: vscode.SymbolKind.Struct,
   enum: vscode.SymbolKind.Enum,
   "enum-member": vscode.SymbolKind.EnumMember,
   function: vscode.SymbolKind.Function,
   method: vscode.SymbolKind.Method,
   variable: vscode.SymbolKind.Variable,
   field: vscode.SymbolKind.Field,
   // A typedef or alias names a type, so it gets the type icon, as C and C++ language servers show it.
   typedef: vscode.SymbolKind.Class,
   macro: vscode.SymbolKind.Function,
   constant: vscode.SymbolKind.Constant,
   include: vscode.SymbolKind.File,
   conditional: vscode.SymbolKind.Boolean,
   directive: vscode.SymbolKind.Property,
};

const makeSymbolKinds: Record<MakeSymbolKind, vscode.SymbolKind> = {
   rule: vscode.SymbolKind.Method,
   variable: vscode.SymbolKind.Variable,
   define: vscode.SymbolKind.Function,
   include: vscode.SymbolKind.File,
   conditional: vscode.SymbolKind.Boolean,
   directive: vscode.SymbolKind.Property,
};

const jinjaSymbolKinds: Record<OutlineKind, vscode.SymbolKind> = {
   macro: vscode.SymbolKind.Function,
   block: vscode.SymbolKind.Namespace,
   set: vscode.SymbolKind.Variable,
   for: vscode.SymbolKind.Array,
   if: vscode.SymbolKind.Boolean,
   branch: vscode.SymbolKind.Boolean,
   with: vscode.SymbolKind.Object,
   call: vscode.SymbolKind.Method,
   filter: vscode.SymbolKind.Operator,
   autoescape: vscode.SymbolKind.Key,
   trans: vscode.SymbolKind.String,
   import: vscode.SymbolKind.Module,
   include: vscode.SymbolKind.File,
   extends: vscode.SymbolKind.Interface,
};

// The Outline view hides the symbols of a kind when its `outline.show*` setting is off.
const outlineKindSettings = new Map<vscode.SymbolKind, string>([
   [vscode.SymbolKind.File, "outline.showFiles"],
   [vscode.SymbolKind.Module, "outline.showModules"],
   [vscode.SymbolKind.Namespace, "outline.showNamespaces"],
   [vscode.SymbolKind.Package, "outline.showPackages"],
   [vscode.SymbolKind.Class, "outline.showClasses"],
   [vscode.SymbolKind.Method, "outline.showMethods"],
   [vscode.SymbolKind.Property, "outline.showProperties"],
   [vscode.SymbolKind.Field, "outline.showFields"],
   [vscode.SymbolKind.Constructor, "outline.showConstructors"],
   [vscode.SymbolKind.Enum, "outline.showEnums"],
   [vscode.SymbolKind.Interface, "outline.showInterfaces"],
   [vscode.SymbolKind.Function, "outline.showFunctions"],
   [vscode.SymbolKind.Variable, "outline.showVariables"],
   [vscode.SymbolKind.Constant, "outline.showConstants"],
   [vscode.SymbolKind.String, "outline.showStrings"],
   [vscode.SymbolKind.Number, "outline.showNumbers"],
   [vscode.SymbolKind.Boolean, "outline.showBooleans"],
   [vscode.SymbolKind.Array, "outline.showArrays"],
   [vscode.SymbolKind.Object, "outline.showObjects"],
   [vscode.SymbolKind.Key, "outline.showKeys"],
   [vscode.SymbolKind.Null, "outline.showNull"],
   [vscode.SymbolKind.EnumMember, "outline.showEnumMembers"],
   [vscode.SymbolKind.Struct, "outline.showStructs"],
   [vscode.SymbolKind.Event, "outline.showEvents"],
   [vscode.SymbolKind.Operator, "outline.showOperators"],
   [vscode.SymbolKind.TypeParameter, "outline.showTypeParameters"],
]);

/**
 * Provides the Outline view, breadcrumbs and Go to Symbol for Jinja templates.
 *
 * The outline holds the Jinja statements of the template: macros, blocks, variables,
 * imports and, optionally, control flow. Their names start with a marker (`[J]` by default, see
 * `jinjaTools.outline.jinjaMarker`) so they can be told from the render target's own symbols. When the template declares a render target
 * other than `text` with `{# target: json #}` on its own line or its filename (such as
 * `config.json.jinja`), it also holds that language's own outline, merged in by position.
 *
 * Each document version is preprocessed once into an in-memory model: the Jinja outline,
 * and the render target's outline built from the text around the Jinja syntax, which is
 * ignored entirely because statements would leave the target language malformed. The
 * Outline view toolbar then combines or separates the two parts on request (everything,
 * only Jinja, only the render target) without parsing the template again.
 *
 * The JSON outline, the C header, C source and C++ source outlines, and the makefile outline are built by
 * tolerant parsers in memory (see {@link buildJsonOutline}, {@link buildCOutline} and {@link buildMakeOutline}),
 * which never fail on the declarations that Jinja statements leave behind. HTML, XML and
 * YAML use VS Code's built-in symbol providers, which only work on documents of their own
 * language: the template is masked into a copy of the same length with the Jinja syntax
 * blanked out (see {@link maskJinja}), served as a virtual document of the target
 * language, and queried with `vscode.executeDocumentSymbolProvider`. Positions in that
 * copy are positions in the template. The YAML and XML outlines need an extension that
 * provides them.
 */
export class JinjaOutline implements vscode.Disposable, vscode.TextDocumentContentProvider {
   private mode: OutlineMode;
   private registration: vscode.Disposable | undefined;
   private readonly disposables: vscode.Disposable[] = [];
   private readonly virtualDocuments = new Map<string, string>();
   private readonly documentIds = new Map<string, number>();
   private readonly models = new Map<string, OutlineModel>();

   /**
    * @param state Memento that remembers the chosen outline mode.
    */
   constructor(private readonly state: vscode.Memento) {
      this.mode = state.get<OutlineMode>(modeSetting, "all");
      this.disposables.push(
         vscode.workspace.registerTextDocumentContentProvider(targetScheme, this),
         vscode.commands.registerCommand("jinjaTools.outline.showAll", () => this.setMode("all")),
         vscode.commands.registerCommand("jinjaTools.outline.showJinja", () => this.setMode("jinja")),
         vscode.commands.registerCommand("jinjaTools.outline.showTarget", () => this.setMode("target")),
         vscode.commands.registerCommand("jinjaTools.outline.collapseAll", () => this.setExpansion("all", false)),
         vscode.commands.registerCommand("jinjaTools.outline.expandAll", () => this.setExpansion("all", true)),
         vscode.commands.registerCommand("jinjaTools.outline.collapseJinja", () => this.setExpansion("jinja", false)),
         vscode.commands.registerCommand("jinjaTools.outline.expandJinja", () => this.setExpansion("jinja", true)),
         vscode.commands.registerCommand("jinjaTools.outline.collapseTarget", () => this.setExpansion("target", false)),
         vscode.commands.registerCommand("jinjaTools.outline.expandTarget", () => this.setExpansion("target", true)),
         vscode.window.onDidChangeActiveTextEditor(() => this.updateContext()),
         vscode.workspace.onDidCloseTextDocument((document) => this.models.delete(document.uri.toString())),
         vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration(controlFlowSetting) || event.affectsConfiguration(markerSetting)) {
               this.register();
            }
         }),
      );
      this.register();
      this.updateContext();
   }

   /** Releases the providers and the virtual documents. */
   dispose(): void {
      this.registration?.dispose();
      this.disposables.forEach((disposable) => disposable.dispose());
   }

   /** Serves the masked template text of a virtual document of the render target language. */
   provideTextDocumentContent(uri: vscode.Uri): string {
      return this.virtualDocuments.get(uri.toString()) ?? "";
   }

   private setMode(mode: OutlineMode): void {
      this.mode = mode;
      void this.state.update(modeSetting, mode);
      this.updateContext();
      this.register();
   }

   private updateContext(): void {
      // An editor without `setContext` only loses the conditions that show the Outline toolbar buttons.
      const setContext = (key: string, value: unknown): void => {
         void Promise.resolve(vscode.commands.executeCommand("setContext", key, value)).catch(() => undefined);
      };
      setContext("jinjaTools.outlineMode", this.mode);
      setContext("jinjaTools.outline.active", vscode.window.activeTextEditor?.document.languageId === "jinja");
   }

   // VS Code asks the symbol providers again whenever one is registered, which refreshes the view.
   private register(): void {
      this.registration?.dispose();
      this.registration = vscode.languages.registerDocumentSymbolProvider(
         "jinja",
         { provideDocumentSymbols: (document) => this.provideDocumentSymbols(document) },
         { label: "Jinja Tools" },
      );
   }

   private async provideDocumentSymbols(document: vscode.TextDocument): Promise<vscode.DocumentSymbol[]> {
      return (await this.buildTree(document)).map((node) => toDocumentSymbol(document, node));
   }

   // The merged tree of the current mode, which is what the Outline view receives.
   private async buildTree(document: vscode.TextDocument): Promise<Array<RangedNode<SymbolValue>>> {
      const model = this.getModel(document);
      const parts = selectOutlineParts(this.mode, model.target);
      const nodes: Array<RangedNode<SymbolValue>> = [];

      if (parts.jinja) {
         const configuration = vscode.workspace.getConfiguration();
         const includeControlFlow = configuration.get<boolean>(controlFlowSetting, true);
         // The built-in Outline shows names as plain text, so a text marker is what tells Jinja items from render target items.
         const marker = configuration.get<string>(markerSetting, defaultMarker).trim();
         const prefix = marker ? `${marker} ` : "";
         for (const node of filterControlFlow(model.jinja, includeControlFlow)) {
            nodes.push({
               start: node.start,
               end: node.end,
               children: [],
               value: {
                  name: `${prefix}${node.name}`,
                  detail: node.detail,
                  kind: jinjaSymbolKinds[node.kind],
                  origin: "jinja",
                  selectionStart: node.selectionStart,
                  selectionEnd: node.selectionEnd,
               },
            });
         }
      }
      if (parts.standard && model.target !== "text") {
         model.targetSymbols ??= this.buildTargetSymbols(document, model.target);
         nodes.push(...(await model.targetSymbols));
      }

      return mergeByContainment(nodes);
   }

   /**
    * Collapses or expands the items of the Outline view that come from Jinja, from the render
    * target, or from both. The Outline only ever changes in the Outline view; the editor is untouched.
    *
    * VS Code has no API for single outline items, so for one origin the tree is collapsed,
    * focused, and then driven with the tree's own key commands, row by row, following the order
    * of the symbols this provider returned (see {@link planOutlineExpansion}). That order is the
    * Outline's default one, by position; another sort order or a filter typed into the view
    * makes the key presses land on other rows. These are VS Code workbench commands: an editor
    * without them, such as Eclipse Theia, gets a message instead and keeps the Outline as it was.
    */
   private async setExpansion(scope: OutlineScope, expand: boolean): Promise<void> {
      try {
         if (scope === "all") {
            await vscode.commands.executeCommand(expand ? "outline.expand" : "outline.collapse");
            return;
         }

         const document = vscode.window.activeTextEditor?.document;
         if (document?.languageId !== "jinja") {
            return;
         }

         const configuration = vscode.workspace.getConfiguration();
         const shown = (node: RangedNode<SymbolValue>): boolean => {
            const setting = outlineKindSettings.get(node.value.kind);
            return setting === undefined || configuration.get<boolean>(setting, true);
         };
         const tree = hideItems(await this.buildTree(document), (node) => !shown(node));
         const steps = planOutlineExpansion(tree, scope, expand);

         await vscode.commands.executeCommand("outline.focus");
         await vscode.commands.executeCommand("outline.collapse");
         await vscode.commands.executeCommand("list.focusFirst");
         for (const step of steps) {
            await vscode.commands.executeCommand(step === "down" ? "list.focusDown" : "list.expand");
         }
         await vscode.commands.executeCommand("list.focusFirst");
      } catch {
         void vscode.window.showInformationMessage("This editor does not support collapsing or expanding Outline items from an extension.");
      }
   }

   // Parses the template once per document version; the parts are combined or separated per request.
   private getModel(document: vscode.TextDocument): OutlineModel {
      const key = document.uri.toString();
      const cached = this.models.get(key);
      if (cached?.version === document.version) {
         return cached;
      }

      const text = document.getText();
      const model: OutlineModel = {
         version: document.version,
         target: findRenderTarget(text, document.uri.path).target,
         jinja: parseTemplate(text).outline,
      };
      this.models.set(key, model);
      return model;
   }

   // All Jinja syntax is ignored: the target outline is built from the text around it.
   private async buildTargetSymbols(
      document: vscode.TextDocument,
      target: LanguageTarget,
   ): Promise<Array<RangedNode<SymbolValue>>> {
      const text = document.getText();
      if (target === "json") {
         return buildJsonOutline(maskJinja(text, "word"), text).map((symbol) => ({
            start: symbol.start,
            end: symbol.end,
            children: [],
            value: {
               name: symbol.name,
               detail: symbol.detail,
               kind: jsonSymbolKinds[symbol.kind],
               origin: "target",
               selectionStart: symbol.selectionStart,
               selectionEnd: symbol.selectionEnd,
            },
         }));
      }
      if (isCTarget(target)) {
         return buildCOutline(maskJinja(text, "word"), text).map((symbol) => ({
            start: symbol.start,
            end: symbol.end,
            children: [],
            value: {
               name: symbol.name,
               detail: symbol.detail,
               kind: cSymbolKinds[symbol.kind],
               origin: "target",
               selectionStart: symbol.selectionStart,
               selectionEnd: symbol.selectionEnd,
            },
         }));
      }
      if (target === "make") {
         return buildMakeOutline(maskJinja(text, "word"), text).map((symbol) => ({
            start: symbol.start,
            end: symbol.end,
            children: [],
            value: {
               name: symbol.name,
               detail: symbol.detail,
               kind: makeSymbolKinds[symbol.kind],
               origin: "target",
               selectionStart: symbol.selectionStart,
               selectionEnd: symbol.selectionEnd,
            },
         }));
      }
      return this.queryBuiltInProvider(document, this.createVirtualDocument(document, text, target));
   }

   // Asks VS Code's symbol providers for the symbols of a document of the target language, as ranged
   // nodes of the template. The document has the template's text with Jinja blanked out, so
   // its positions are the template's positions.
   private async queryBuiltInProvider(
      document: vscode.TextDocument,
      uri: vscode.Uri,
   ): Promise<Array<RangedNode<SymbolValue>>> {
      let symbols: Array<vscode.DocumentSymbol | vscode.SymbolInformation> | undefined;
      try {
         symbols = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", uri);
      } catch {
         return [];
      }

      const nodes: Array<RangedNode<SymbolValue>> = [];
      const collect = (symbol: vscode.DocumentSymbol | vscode.SymbolInformation): void => {
         const isInformation = "location" in symbol;
         const range = isInformation ? symbol.location.range : symbol.range;
         const selection = isInformation ? range : symbol.selectionRange;
         nodes.push({
            start: document.offsetAt(range.start),
            end: document.offsetAt(range.end),
            children: [],
            value: {
               name: symbol.name,
               detail: isInformation ? symbol.containerName : symbol.detail,
               kind: symbol.kind,
               origin: "target",
               selectionStart: document.offsetAt(selection.start),
               selectionEnd: document.offsetAt(selection.end),
            },
         });
         if (!isInformation) {
            symbol.children.forEach(collect);
         }
      };
      symbols?.forEach(collect);
      return nodes;
   }

   // The file extension makes VS Code open the virtual document in the target language.
   private createVirtualDocument(document: vscode.TextDocument, text: string, target: LanguageTarget): vscode.Uri {
      const source = document.uri.toString();
      if (!this.documentIds.has(source)) {
         this.documentIds.set(source, this.documentIds.size + 1);
      }
      const name = document.uri.path.split("/").pop() || "template";
      const uri = vscode.Uri.from({
         scheme: targetScheme,
         path: `/${this.documentIds.get(source)}/${name}.${targetFileExtension(target)}`,
         query: `version=${document.version}`,
      });

      this.virtualDocuments.set(uri.toString(), maskJinja(text));
      for (const key of [...this.virtualDocuments.keys()].slice(0, Math.max(0, this.virtualDocuments.size - maxVirtualDocuments))) {
         this.virtualDocuments.delete(key);
      }
      return uri;
   }
}

function toDocumentSymbol(document: vscode.TextDocument, node: RangedNode<SymbolValue>): vscode.DocumentSymbol {
   const range = new vscode.Range(document.positionAt(node.start), document.positionAt(node.end));
   const selectionStart = Math.min(Math.max(node.value.selectionStart, node.start), node.end);
   const selectionEnd = Math.min(Math.max(node.value.selectionEnd, selectionStart), node.end);
   const symbol = new vscode.DocumentSymbol(
      node.value.name.trim() || "(unnamed)",
      node.value.detail,
      node.value.kind,
      range,
      new vscode.Range(document.positionAt(selectionStart), document.positionAt(selectionEnd)),
   );
   symbol.children = node.children.map((child) => toDocumentSymbol(document, child));
   return symbol;
}
