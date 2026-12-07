import * as vscode from "vscode";
import { explainFilterCompletion, getJinjaCompletions, formatVariableCompletionDocs } from "./completions";
import { JinjaDiagnostics } from "./diagnostics";
import { JinjaOutline } from "./outlineProvider";
import { explainJinjaAt, formatJinjaHover } from "./explanations";
import { matchesJinjaFile } from "./filePatterns";
import { FoldScope, getFoldRanges, getFoldStartLines } from "./folding";
import { FoldPersistence } from "./foldPersistence";
import { getImportedTemplatePath } from "./importedTemplate";
import { OfficialDocumentationCache } from "./officialDocs";
import {
   describeTemplateVariableKind,
   findTemplateVariableAt,
   findTemplateVariableDefinition,
   formatTemplateVariableDocs,
   getTemplateVariableDefinitions,
   TemplateVariableDefinition,
} from "./templateSymbols";

const filePatternsSetting = "jinjaTools.filePatterns";
const customFilterDescriptionsSetting = "jinjaTools.customFilterDescriptions";

/**
 * Folds or unfolds the regions of one scope in the active Jinja editor.
 *
 * The built-in `editor.foldAll` would fold every region, so this folds the regions of
 * the scope individually by start line and leaves every other region in its current
 * state. The scope is the Jinja constructs, the render target's structure (JSON, HTML,
 * XML, YAML), or both.
 */
async function setFolding(scope: FoldScope, fold: boolean, persistence: FoldPersistence): Promise<void> {
   const editor = vscode.window.activeTextEditor;
   if (editor?.document.languageId !== "jinja") {
      return;
   }

   const selectionLines = getFoldStartLines(editor.document.getText(), scope);
   if (selectionLines.length > 0) {
      try {
         await vscode.commands.executeCommand(fold ? "editor.fold" : "editor.unfold", {
            levels: 1,
            direction: "down",
            selectionLines,
         });
      } catch {
         // Editors other than VS Code may not have the `editor.fold` commands or their arguments.
         void vscode.window.showInformationMessage("This editor does not support folding regions from an extension.");
         return;
      }
      persistence.recordFolding(editor.document, selectionLines, fold);
   }
}

const completionDocumentation = new WeakMap<vscode.CompletionItem, () => vscode.MarkdownString>();

function getCustomFilterDescriptions(): Record<string, string> {
   return vscode.workspace
      .getConfiguration()
      .get<Record<string, string>>(customFilterDescriptionsSetting, {});
}

function getExplanation(document: vscode.TextDocument, position: vscode.Position) {
   return explainJinjaAt(document.getText(), document.offsetAt(position), getCustomFilterDescriptions());
}

/**
 * Builds the hover markdown for an explanation, preferring the cached official description.
 * Completion suggestions use the same markdown so selecting one shows the hover content.
 */
function formatExplanationMarkdown(
   explanation: NonNullable<ReturnType<typeof getExplanation>>,
   officialDocs: OfficialDocumentationCache,
): vscode.MarkdownString {
   const officialDescription = officialDocs.getDescription(explanation);
   const description =
      officialDescription && explanation.kind === "whitespace-control"
         ? `${officialDescription} ${explanation.description}`
         : officialDescription ?? explanation.description;
   return new vscode.MarkdownString(
      formatJinjaHover({ ...explanation, description }, Boolean(officialDescription)),
   );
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
   } catch {
      // Editors report a missing file differently (some as a plain error), so any failure means "not found".
      return false;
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
   const line = document.lineAt(document.positionAt(definition.offset).line).text;
   const markdown = new vscode.MarkdownString(
      formatTemplateVariableDocs(definition, line, resolved.importedFrom),
   );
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
   const foldPersistence = new FoldPersistence(context.globalState);
   context.subscriptions.push(foldPersistence, new JinjaDiagnostics(), new JinjaOutline(context.workspaceState));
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

            return new vscode.Hover(formatExplanationMarkdown(explanation, officialDocs));
         },
      }),
      vscode.languages.registerFoldingRangeProvider("jinja", {
         provideFoldingRanges(document) {
            foldPersistence.notifyRangesComputed(document);
            return getFoldRanges(document.getText()).map(
               (range) =>
                  new vscode.FoldingRange(
                     range.start,
                     range.end,
                     range.kind === "comment" ? vscode.FoldingRangeKind.Comment : vscode.FoldingRangeKind.Region,
                  ),
            );
         },
      }),
      vscode.commands.registerCommand("jinjaTools.foldAll", () => setFolding("jinja", true, foldPersistence)),
      vscode.commands.registerCommand("jinjaTools.unfoldAll", () => setFolding("jinja", false, foldPersistence)),
      vscode.commands.registerCommand("jinjaTools.foldTarget", () => setFolding("target", true, foldPersistence)),
      vscode.commands.registerCommand("jinjaTools.unfoldTarget", () => setFolding("target", false, foldPersistence)),
      vscode.commands.registerCommand("jinjaTools.foldEverything", () => setFolding("all", true, foldPersistence)),
      vscode.commands.registerCommand("jinjaTools.unfoldEverything", () => setFolding("all", false, foldPersistence)),
      vscode.languages.registerCompletionItemProvider(
         "jinja",
         {
            provideCompletionItems(document, position) {
               const customDescriptions = getCustomFilterDescriptions();
               const text = document.getText();
               const completions = getJinjaCompletions(text, document.offsetAt(position), customDescriptions);
               if (!completions) {
                  return undefined;
               }

               const range = new vscode.Range(
                  document.positionAt(completions.replaceStart),
                  document.positionAt(completions.replaceEnd),
               );
               return completions.items.map((completion) => {
                  if (completion.kind === "variable") {
                     const item = new vscode.CompletionItem(
                        completion.name,
                        completion.definition.kind === "macro"
                           ? vscode.CompletionItemKind.Function
                           : vscode.CompletionItemKind.Variable,
                     );
                     item.detail = describeTemplateVariableKind(completion.definition);
                     item.range = range;
                     item.sortText = `0_${completion.name}`;
                     completionDocumentation.set(item, () => new vscode.MarkdownString(formatVariableCompletionDocs(completion)));
                     return item;
                  }

                  const item = new vscode.CompletionItem(completion.name, vscode.CompletionItemKind.Function);
                  item.detail = completion.explanation.custom ? "Custom Jinja filter" : "Jinja filter";
                  item.range = range;
                  item.sortText = `${completion.explanation.custom ? "0" : "1"}_${completion.name}`;
                  completionDocumentation.set(item, () =>
                     formatExplanationMarkdown(
                        explainFilterCompletion(text, completions, completion, customDescriptions),
                        officialDocs,
                     ),
                  );
                  return item;
               });
            },
            // Documentation is built when an item is focused, so the side panel
            // shows the same hover content as the token would have in the template.
            resolveCompletionItem(item) {
               item.documentation = completionDocumentation.get(item)?.();
               return item;
            },
         },
         "|",
      ),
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
            ...(explanation.documentationUrl ? ["Open official documentation"] : []),
         );
         if (action === "Open official documentation" && explanation.documentationUrl) {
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
