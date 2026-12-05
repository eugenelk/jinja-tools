import * as vscode from "vscode";
import { explainJinjaAt, formatJinjaHover } from "./explanations";
import { matchesJinjaFile } from "./filePatterns";
import { getImportedTemplatePath } from "./importedTemplate";
import { OfficialDocumentationCache } from "./officialDocs";
import {
   findTemplateVariableAt,
   findTemplateVariableDefinition,
   getTemplateVariableDefinitions,
   TemplateVariableDefinition,
} from "./templateSymbols";

const filePatternsSetting = "jinjaTools.filePatterns";
const customFilterDescriptionsSetting = "jinjaTools.customFilterDescriptions";

function getExplanation(document: vscode.TextDocument, position: vscode.Position) {
   const customDescriptions = vscode.workspace
      .getConfiguration()
      .get<Record<string, string>>(customFilterDescriptionsSetting, {});
   return explainJinjaAt(document.getText(), document.offsetAt(position), customDescriptions);
}

function formatExplanation(explanation: NonNullable<ReturnType<typeof getExplanation>>): string {
   const label = explanation.custom ? "Custom Jinja filter" : `Jinja ${explanation.kind}`;
   return `${label}: ${explanation.name}\n${explanation.description}\n${explanation.context}`;
}

async function openImportedTemplate(document: vscode.TextDocument, position: vscode.Position): Promise<void> {
   const templatePath = getImportedTemplatePath(document.getText(), document.offsetAt(position));
   if (!templatePath) {
      void vscode.window.showInformationMessage(
         "Place the cursor on a static template path in a Jinja import statement to open it.",
      );
      return;
   }

   const uri = await findImportedUri(document.uri, templatePath);
   if (uri) {
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
      return;
   }

   void vscode.window.showErrorMessage(`Could not find imported Jinja template "${templatePath}".`);
}

async function fileExists(uri: vscode.Uri): Promise<boolean> {
   try {
      await vscode.workspace.fs.stat(uri);
      return true;
   } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") {
         return false;
      }
      throw error;
   }
}

function escapeGlobPath(value: string): string {
   return value.replace(/[{}[\]!]/g, "\\$&");
}

async function findImportedUri(documentUri: vscode.Uri, templatePath: string): Promise<vscode.Uri | undefined> {
   const normalizedPath = templatePath.replace(/\\/g, "/");
   const parts = normalizedPath.split("/").filter((part) => part.length > 0 && part !== ".");
   const baseUris: vscode.Uri[] = [];

   if (!normalizedPath.startsWith("/")) {
      baseUris.push(vscode.Uri.joinPath(documentUri, ".."));
   }
   for (const folder of vscode.workspace.workspaceFolders ?? []) {
      baseUris.push(folder.uri);
   }

   for (const baseUri of baseUris) {
      const target = vscode.Uri.joinPath(baseUri, ...parts);
      if (await fileExists(target)) {
         return target;
      }
   }

   for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const relativePattern = new vscode.RelativePattern(folder, `**/${escapeGlobPath(normalizedPath)}`);
      const matches = await vscode.workspace.findFiles(relativePattern, undefined, 1);
      if (matches.length > 0) {
         return matches[0];
      }
   }

   return undefined;
}

interface ResolvedTemplateVariable {
   document: vscode.TextDocument;
   definition: TemplateVariableDefinition;
   definitionRange: vscode.Range;
   hoverRange: vscode.Range;
   importedFrom?: string;
}

const importedDocumentCache = new Map<string, Promise<vscode.TextDocument | undefined>>();

async function resolveTemplateVariable(
   document: vscode.TextDocument,
   position: vscode.Position,
): Promise<ResolvedTemplateVariable | undefined> {
   const reference = findTemplateVariableAt(document.getText(), document.offsetAt(position));
   if (!reference) {
      return undefined;
   }

   const definition = findTemplateVariableDefinition(
      getTemplateVariableDefinitions(document.getText()),
      reference.rootName,
      reference.offset,
   );
   if (!definition) {
      return undefined;
   }

   if (!definition.importedPath) {
      const start = document.positionAt(definition.offset);
      const end = start.translate(0, definition.name.length);
      return {
         document,
         definition,
         definitionRange: new vscode.Range(start, end),
         hoverRange: getReferenceRange(document, reference),
      };
   }

   const importedDocument = await getImportedDocument(document.uri, definition.importedPath);
   if (!importedDocument) {
      return undefined;
   }
   const importedName = definition.importedName ?? reference.memberName?.split(".")[0];
   if (importedName) {
      const importedDefinition = findTemplateVariableDefinition(
         getTemplateVariableDefinitions(importedDocument.getText()),
         importedName,
         importedDocument.getText().length,
      );
      if (importedDefinition) {
         const start = importedDocument.positionAt(importedDefinition.offset);
         const end = start.translate(0, importedDefinition.name.length);
         return {
            document: importedDocument,
            definition: importedDefinition,
            definitionRange: new vscode.Range(start, end),
            hoverRange: getReferenceRange(document, reference),
            importedFrom: definition.importedPath,
         };
      }
   }

   const start = new vscode.Position(0, 0);
   return {
      document: importedDocument,
      definition,
      definitionRange: new vscode.Range(start, start),
      hoverRange: getReferenceRange(document, reference),
      importedFrom: definition.importedPath,
   };
}

function getReferenceRange(
   document: vscode.TextDocument,
   reference: NonNullable<ReturnType<typeof findTemplateVariableAt>>,
): vscode.Range {
   const start = document.positionAt(reference.offset);
   const end = document.positionAt(reference.offset + reference.name.length);
   return new vscode.Range(start, end);
}

async function getImportedDocument(
   documentUri: vscode.Uri,
   templatePath: string,
): Promise<vscode.TextDocument | undefined> {
   const key = `${documentUri.toString()}::${templatePath}`;
   const cached = importedDocumentCache.get(key);
   if (cached) {
      return cached;
   }

   const pending = (async () => {
      const uri = await findImportedUri(documentUri, templatePath);
      return uri ? vscode.workspace.openTextDocument(uri) : undefined;
   })();
   importedDocumentCache.set(key, pending);
   try {
      const document = await pending;
      if (!document) {
         importedDocumentCache.delete(key);
      }
      return document;
   } catch (error) {
      importedDocumentCache.delete(key);
      throw error;
   }
}

function formatVariableHover(resolved: ResolvedTemplateVariable): vscode.Hover {
   const { document, definition } = resolved;
   const line = document
      .lineAt(document.positionAt(definition.offset).line)
      .text.trim()
      .replace(/`/g, "\\`");
   const kind =
      definition.kind === "import"
         ? definition.importedName
            ? "imported template variable"
            : "imported template"
         : `template variable (${definition.kind})`;
   const markdown = new vscode.MarkdownString();
   markdown.appendMarkdown(`${kind}: \`${definition.name}\`\n\n`);
   markdown.appendMarkdown(`Defined by \`${line}\``);
   if (resolved.importedFrom) {
      markdown.appendMarkdown(`\n\nImported from \`${resolved.importedFrom}\``);
   }
   markdown.isTrusted = false;
   return new vscode.Hover(markdown, resolved.hoverRange);
}

/**
 * Activates Jinja file association for configured filename patterns.
 *
 * Matching files are assigned the contributed `jinja` language mode when
 * opened. Updating the setting also re-evaluates documents already open.
 */
export function activate(context: vscode.ExtensionContext): void {
   const officialDocs = new OfficialDocumentationCache(context.globalState);
   const applyLanguage = (document: vscode.TextDocument): void => {
      if (document.languageId === "jinja") {
         officialDocs.prefetch();
         return;
      }

      const patterns = vscode.workspace
         .getConfiguration()
         .get<string[]>(filePatternsSetting, ["*.jinja"]);
      if (!matchesJinjaFile(document.uri.path, patterns)) {
         return;
      }

      officialDocs.prefetch();
      void vscode.languages.setTextDocumentLanguage(document, "jinja").then(
         undefined,
         (error: unknown) => {
            const detail = error instanceof Error ? error.message : String(error);
            void vscode.window.showErrorMessage(
               `Unable to set Jinja language mode for ${document.uri.toString()}: ${detail}`,
            );
         },
      );
   };

   context.subscriptions.push(
      vscode.commands.registerCommand("jinjaTools.openImportedTemplate", async () => {
         const editor = vscode.window.activeTextEditor;
         if (!editor || editor.document.languageId !== "jinja") {
            return;
         }

         try {
            const position = editor.selection.isEmpty ? editor.selection.active : editor.selection.start;
            await openImportedTemplate(editor.document, position);
         } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            void vscode.window.showErrorMessage(`Unable to open imported Jinja template: ${detail}`);
         }
      }),
      vscode.commands.registerCommand("jinjaTools.goToVariableDefinition", async () => {
         const editor = vscode.window.activeTextEditor;
         if (!editor || editor.document.languageId !== "jinja") {
            return;
         }

         try {
            const position = editor.selection.isEmpty ? editor.selection.active : editor.selection.start;
            const resolvedVariable = await resolveTemplateVariable(editor.document, position);
            if (!resolvedVariable) {
               void vscode.window.showInformationMessage(
                  "No template variable definition was found at this position.",
               );
               return;
            }

            const targetEditor = await vscode.window.showTextDocument(resolvedVariable.document);
            targetEditor.selection = new vscode.Selection(
               resolvedVariable.definitionRange.start,
               resolvedVariable.definitionRange.end,
            );
            targetEditor.revealRange(
               resolvedVariable.definitionRange,
               vscode.TextEditorRevealType.InCenterIfOutsideViewport,
            );
         } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            void vscode.window.showErrorMessage(`Unable to navigate to Jinja variable definition: ${detail}`);
         }
      }),
      vscode.languages.registerHoverProvider("jinja", {
         async provideHover(document, position) {
            const resolvedVariable = await resolveTemplateVariable(document, position);
            if (resolvedVariable) {
               return formatVariableHover(resolvedVariable);
            }

            const explanation = getExplanation(document, position);
            if (!explanation) {
               return undefined;
            }

            const officialDescription = officialDocs.getDescription(explanation);
            const description =
               officialDescription && explanation.kind === "whitespace-control"
                  ? `${officialDescription} ${explanation.description}`
                  : officialDescription ?? explanation.description;
            const content = new vscode.MarkdownString(
               formatJinjaHover(
                  { ...explanation, description },
                  Boolean(officialDescription),
               ),
            );
            return new vscode.Hover(content);
         },
      }),
      vscode.languages.registerDefinitionProvider("jinja", {
         async provideDefinition(document, position) {
            const resolvedVariable = await resolveTemplateVariable(document, position);
            if (!resolvedVariable) {
               return undefined;
            }
            return new vscode.Location(resolvedVariable.document.uri, resolvedVariable.definitionRange);
         },
      }),
      vscode.commands.registerCommand("jinjaTools.explainToken", async () => {
         const editor = vscode.window.activeTextEditor;
         if (!editor || editor.document.languageId !== "jinja") {
            return;
         }

         const position = editor.selection.isEmpty ? editor.selection.active : editor.selection.start;
         const explanation = getExplanation(editor.document, position);
         if (!explanation) {
            return;
         }

         const action = await vscode.window.showInformationMessage(
            formatExplanation(explanation),
            "Open official documentation",
         );
         if (action === "Open official documentation") {
            await vscode.env.openExternal(vscode.Uri.parse(explanation.documentationUrl));
         }
      }),
      vscode.workspace.onDidOpenTextDocument(applyLanguage),
      vscode.workspace.onDidChangeConfiguration((event) => {
         if (event.affectsConfiguration(filePatternsSetting)) {
            vscode.workspace.textDocuments.forEach(applyLanguage);
         }
      }),
   );

   vscode.workspace.textDocuments.forEach(applyLanguage);
}

/**
 * Deactivates Jinja Tools.
 *
 * VS Code disposes subscriptions registered on the extension context during
 * deactivation, so no additional cleanup is required.
 */
export function deactivate(): void {}
