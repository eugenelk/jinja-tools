import * as vscode from "vscode";
import { ParsedTemplate, Problem, TemplateReference, parseTemplate } from "./jinjaParser";
import { findUnusedVariables, missingTemplateProblem } from "./templateAnalysis";
import { findRelatedTemplates, resolveTemplate } from "./templateGraph";

const enabledSetting = "jinjaTools.diagnostics.enabled";
const filePatternsSetting = "jinjaTools.filePatterns";
const customFilterDescriptionsSetting = "jinjaTools.customFilterDescriptions";
const refreshDelayMs = 400;
const maxWorkspaceFiles = 2000;

interface IndexedTemplate {
   key: string;
   uri: vscode.Uri;
   parsed: ParsedTemplate;
}

/**
 * Publishes Jinja problems to the editor and the Problems panel.
 *
 * Each open Jinja file is checked for statement, keyword and expression syntax errors,
 * standard filter misuse, and templates that cannot be found. Variables that are set
 * but never read in the file or any template related to it through `extends`,
 * `include`, `import` and `from` are warnings. Variables that are read but never set
 * are not reported, because the rendering application supplies them. See
 * {@link parseTemplate} and {@link findUnusedVariables} for the rules.
 */
export class JinjaDiagnostics implements vscode.Disposable {
   private readonly collection = vscode.languages.createDiagnosticCollection("jinja");
   private readonly cache = new Map<string, { stamp: string; parsed: ParsedTemplate }>();
   private readonly subscriptions: vscode.Disposable[] = [];
   private watcher: vscode.FileSystemWatcher | undefined;
   private workspaceFiles: Map<string, vscode.Uri> | undefined;
   private timer: NodeJS.Timeout | undefined;
   private running = false;
   private rerun = false;

   constructor() {
      this.subscriptions.push(
         this.collection,
         vscode.workspace.onDidOpenTextDocument(() => this.schedule()),
         vscode.workspace.onDidChangeTextDocument((event) => event.contentChanges.length > 0 && this.schedule()),
         vscode.workspace.onDidCloseTextDocument((document) => this.collection.delete(document.uri)),
         vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration(filePatternsSetting)) {
               this.resetWorkspaceIndex();
            }
            if (event.affectsConfiguration("jinjaTools")) {
               this.cache.clear();
               this.schedule();
            }
         }),
      );
      this.resetWorkspaceIndex();
      this.schedule();
   }

   /** Stops watching the workspace and removes all published problems. */
   dispose(): void {
      clearTimeout(this.timer);
      this.watcher?.dispose();
      this.subscriptions.forEach((subscription) => subscription.dispose());
   }

   private schedule(): void {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.refresh(), refreshDelayMs);
   }

   // Rebuilds the file watcher and forgets the known template files.
   private resetWorkspaceIndex(): void {
      this.watcher?.dispose();
      this.workspaceFiles = undefined;
      this.watcher = vscode.workspace.createFileSystemWatcher(getTemplateGlob());
      const changed = (uri: vscode.Uri): void => {
         this.cache.delete(keyOf(uri));
         this.schedule();
      };
      const listChanged = (uri: vscode.Uri): void => {
         this.workspaceFiles = undefined;
         changed(uri);
      };
      this.watcher.onDidChange(changed);
      this.watcher.onDidCreate(listChanged);
      this.watcher.onDidDelete(listChanged);
   }

   private async refresh(): Promise<void> {
      if (this.running) {
         this.rerun = true;
         return;
      }

      this.running = true;
      try {
         await this.publish();
      } catch (error) {
         console.error("Jinja Tools: unable to update diagnostics", error);
      } finally {
         this.running = false;
         if (this.rerun) {
            this.rerun = false;
            this.schedule();
         }
      }
   }

   private async publish(): Promise<void> {
      const configuration = vscode.workspace.getConfiguration();
      const openDocuments = vscode.workspace.textDocuments.filter(
         (document) => document.languageId === "jinja" && (document.uri.scheme === "file" || document.uri.scheme === "untitled"),
      );

      if (!configuration.get<boolean>(enabledSetting, true)) {
         this.collection.clear();
         return;
      }

      const customFilters = new Set(Object.keys(configuration.get<Record<string, string>>(customFilterDescriptionsSetting, {})));
      const templates = await this.indexTemplates(openDocuments, customFilters);

      const known = new Set(templates.keys());
      const roots = (vscode.workspace.workspaceFolders ?? []).map((folder) => keyOf(folder.uri));
      const edges = new Map<string, string[]>();
      const unresolved = new Map<string, TemplateReference[]>();

      for (const template of templates.values()) {
         const targets: string[] = [];
         for (const reference of template.parsed.references) {
            const resolved = resolveTemplate(template.key, reference.path, known, roots);
            if (resolved) {
               targets.push(resolved);
            } else if (!reference.ignoreMissing) {
               unresolved.set(template.key, [...(unresolved.get(template.key) ?? []), reference]);
            }
         }
         edges.set(template.key, targets);
      }

      for (const document of openDocuments) {
         const key = keyOf(document.uri);
         const template = templates.get(key);
         if (!template) {
            continue;
         }

         const family = findRelatedTemplates(key, edges).flatMap((related) => templates.get(related)?.parsed ?? []);
         const problems: Problem[] = [
            ...template.parsed.problems,
            ...findUnusedVariables(template.parsed, family),
            ...(unresolved.get(key) ?? []).map(missingTemplateProblem),
         ];
         this.collection.set(document.uri, problems.map((problem) => toDiagnostic(document, problem)));
      }
   }

   // Parses every known template, reusing cached results for unchanged files.
   private async indexTemplates(
      openDocuments: readonly vscode.TextDocument[],
      customFilters: ReadonlySet<string>,
   ): Promise<Map<string, IndexedTemplate>> {
      this.workspaceFiles ??= await findWorkspaceTemplates();

      const uris = new Map(this.workspaceFiles);
      const open = new Map<string, vscode.TextDocument>();
      for (const document of openDocuments) {
         uris.set(keyOf(document.uri), document.uri);
         open.set(keyOf(document.uri), document);
      }
      const filterStamp = [...customFilters].sort().join(",");

      const entries = await Promise.all(
         [...uris].map(async ([key, uri]): Promise<IndexedTemplate | undefined> => {
            const document = open.get(key);
            const stamp = `${document ? `v${document.version}` : "disk"}|${filterStamp}`;
            const cached = this.cache.get(key);
            if (cached?.stamp === stamp) {
               return { key, uri, parsed: cached.parsed };
            }

            const text = document?.getText() ?? (await readText(uri));
            if (text === undefined) {
               return undefined;
            }
            const parsed = parseTemplate(text, customFilters);
            this.cache.set(key, { stamp, parsed });
            return { key, uri, parsed };
         }),
      );
      return new Map(entries.flatMap((entry) => (entry ? [[entry.key, entry] as const] : [])));
   }
}

function keyOf(uri: vscode.Uri): string {
   return (uri.scheme === "file" ? uri.path : uri.toString()).toLowerCase();
}

function getTemplateGlob(): string {
   const patterns = vscode.workspace.getConfiguration().get<string[]>(filePatternsSetting, ["*.jinja"]);
   const globs = patterns.map((pattern) => pattern.trim()).filter((pattern) => pattern.length > 0).map((pattern) => `**/${pattern}`);
   return globs.length === 1 ? globs[0] : `{${globs.join(",")}}`;
}

async function findWorkspaceTemplates(): Promise<Map<string, vscode.Uri>> {
   const files = await vscode.workspace.findFiles(
      getTemplateGlob(),
      "**/{node_modules,_build,.git,.venv,out}/**",
      maxWorkspaceFiles,
   );
   return new Map(files.map((uri) => [keyOf(uri), uri]));
}

async function readText(uri: vscode.Uri): Promise<string | undefined> {
   try {
      return new TextDecoder("utf-8").decode(await vscode.workspace.fs.readFile(uri));
   } catch {
      return undefined;
   }
}

function toDiagnostic(document: vscode.TextDocument, problem: Problem): vscode.Diagnostic {
   const range = new vscode.Range(document.positionAt(problem.start), document.positionAt(problem.end));
   const diagnostic = new vscode.Diagnostic(
      range,
      problem.message,
      problem.severity === "error" ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
   );
   diagnostic.source = "Jinja Tools";
   diagnostic.code = problem.code;
   if (problem.unnecessary) {
      diagnostic.tags = [vscode.DiagnosticTag.Unnecessary];
   }
   return diagnostic;
}
