import * as vscode from "vscode";
import { getFoldRanges } from "./folding";
import { SavedFold, resolveSavedFolds, shiftSavedFolds, updateSavedFolds } from "./foldState";

const storageKey = "jinjaTools.foldState";
const maxFiles = 200;
const saveDelayMs = 500;
const restoreDelayMs = 150;
const restoreSettleMs = 300;
const restoreAttempts = 4;

function delay(milliseconds: number): Promise<void> {
   return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

interface StoredFile {
   folds: SavedFold[];
   updated: number;
}

/**
 * Remembers which regions are folded in each Jinja file and restores them when
 * the file is opened again, including in a later VS Code session.
 *
 * Folds are saved in the extension's global state per file, keyed by URI, for the
 * most recently used files. Each fold is stored as its start line plus that
 * line's text, so it can be re-attached to the right code if the file changed
 * while it was closed.
 *
 * VS Code reads fold state only through the visible ranges of an editor, so state
 * is captured while the folded region is inside the viewport. See
 * {@link updateSavedFolds}.
 */
export class FoldPersistence implements vscode.Disposable {
   private readonly files: Map<string, StoredFile>;
   private readonly restored = new Set<string>();
   private readonly pending = new Set<string>();
   private readonly settling = new Set<string>();
   private readonly rangeCache = new Map<string, { version: number; ranges: ReturnType<typeof getFoldRanges> }>();
   private readonly subscriptions: vscode.Disposable[];
   private saveTimer: NodeJS.Timeout | undefined;

   /**
    * @param state Memento that stores fold state across sessions.
    */
   constructor(private readonly state: vscode.Memento) {
      this.files = new Map(Object.entries(state.get<Record<string, StoredFile>>(storageKey, {})));
      this.subscriptions = [
         vscode.window.onDidChangeTextEditorVisibleRanges((event) => this.capture(event.textEditor)),
         vscode.window.onDidChangeActiveTextEditor((editor) => editor && this.scheduleRestore(editor.document)),
         vscode.workspace.onDidChangeTextDocument((event) => this.shift(event)),
         vscode.workspace.onDidCloseTextDocument((document) => {
            const key = document.uri.toString();
            this.restored.delete(key);
            this.rangeCache.delete(key);
         }),
      ];
   }

   /**
    * Called whenever fold ranges are computed for a document, which is when the
    * editor can accept fold commands for it.
    *
    * @param document Document whose fold ranges were just computed.
    */
   notifyRangesComputed(document: vscode.TextDocument): void {
      this.scheduleRestore(document);
   }

   /**
    * Records folds made by this extension's own fold and unfold commands, which may
    * cover regions outside the viewport that could not be observed otherwise.
    *
    * @param document Document that was folded or unfolded.
    * @param lines Start lines of the affected fold ranges.
    * @param folded True when the ranges were folded, false when they were unfolded.
    */
   recordFolding(document: vscode.TextDocument, lines: readonly number[], folded: boolean): void {
      const key = document.uri.toString();
      if (!this.restored.has(key)) {
         return;
      }

      const changed = new Set(lines);
      const kept = (this.files.get(key)?.folds ?? []).filter((fold) => !changed.has(fold.line));
      const added = folded ? lines.map((line) => ({ line, text: document.lineAt(line).text.trim() })) : [];
      this.set(key, [...kept, ...added].sort((left, right) => left.line - right.line));
   }

   /** Writes any unsaved change and stops listening to editor events. */
   dispose(): void {
      this.flush();
      this.subscriptions.forEach((subscription) => subscription.dispose());
   }

   private scheduleRestore(document: vscode.TextDocument): void {
      const key = document.uri.toString();
      if (document.languageId !== "jinja" || this.restored.has(key) || this.pending.has(key)) {
         return;
      }
      if (!this.files.get(key)?.folds.length) {
         this.restored.add(key);
         return;
      }
      // `editor.fold` acts on the active editor, so wait until the file is shown.
      if (vscode.window.activeTextEditor?.document !== document) {
         return;
      }

      this.pending.add(key);
      setTimeout(() => void this.restore(document), restoreDelayMs);
   }

   private async restore(document: vscode.TextDocument): Promise<void> {
      const key = document.uri.toString();
      this.pending.delete(key);
      if (vscode.window.activeTextEditor?.document !== document) {
         return;
      }

      this.restored.add(key);
      const lines = resolveSavedFolds(
         this.files.get(key)?.folds ?? [],
         this.getRanges(document),
         (line) => document.lineAt(line).text,
      );
      if (lines.length === 0) {
         return;
      }

      // Folding triggers visible-range events; ignore them until the editor settles.
      this.settling.add(key);
      try {
         const expected = lines.map((line) => ({ line, text: document.lineAt(line).text.trim() }));
         for (let attempt = 0; attempt < restoreAttempts; attempt += 1) {
            if (vscode.window.activeTextEditor?.document !== document) {
               return;
            }
            try {
               await vscode.commands.executeCommand("editor.fold", { levels: 1, direction: "down", selectionLines: lines });
            } catch {
               // The editor has no `editor.fold` with these arguments; leave the file as it opened.
               return;
            }
            await delay(restoreSettleMs);

            // A fold inside the viewport that is still open means the editor was not ready yet.
            const editor = vscode.window.activeTextEditor;
            const shown = updateSavedFolds(
               expected,
               this.getRanges(document),
               editor.visibleRanges.map((range) => ({ start: range.start.line, end: range.end.line })),
               (line) => document.lineAt(line).text,
            );
            if (shown.length === expected.length) {
               return;
            }
         }
      } finally {
         this.settling.delete(key);
      }
   }

   private capture(editor: vscode.TextEditor): void {
      const { document } = editor;
      const key = document.uri.toString();
      if (document.languageId !== "jinja" || !this.restored.has(key) || this.settling.has(key)) {
         return;
      }

      const before = this.files.get(key)?.folds ?? [];
      const after = updateSavedFolds(
         before,
         this.getRanges(document),
         editor.visibleRanges.map((range) => ({ start: range.start.line, end: range.end.line })),
         (line) => document.lineAt(line).text,
      );
      if (JSON.stringify(before) !== JSON.stringify(after)) {
         this.set(key, after);
      }
   }

   private shift(event: vscode.TextDocumentChangeEvent): void {
      const key = event.document.uri.toString();
      let folds = this.files.get(key)?.folds;
      if (!folds || folds.length === 0) {
         return;
      }

      // Changes are in pre-edit coordinates; apply the last one first so earlier ones stay valid.
      for (const change of [...event.contentChanges].sort((left, right) => right.range.start.line - left.range.start.line)) {
         folds = shiftSavedFolds(folds, {
            startLine: change.range.start.line,
            endLine: change.range.end.line,
            insertedBreaks: change.text.split(/\r\n|\r|\n/).length - 1,
         });
      }
      this.set(key, folds);
   }

   private getRanges(document: vscode.TextDocument): ReturnType<typeof getFoldRanges> {
      const key = document.uri.toString();
      const cached = this.rangeCache.get(key);
      if (cached?.version === document.version) {
         return cached.ranges;
      }
      const ranges = getFoldRanges(document.getText());
      this.rangeCache.set(key, { version: document.version, ranges });
      return ranges;
   }

   private set(key: string, folds: SavedFold[]): void {
      if (folds.length === 0) {
         this.files.delete(key);
      } else {
         this.files.set(key, { folds, updated: Date.now() });
      }
      this.saveTimer ??= setTimeout(() => this.flush(), saveDelayMs);
   }

   private flush(): void {
      if (this.saveTimer) {
         clearTimeout(this.saveTimer);
         this.saveTimer = undefined;
      }

      const newest = [...this.files].sort(([, left], [, right]) => right.updated - left.updated).slice(0, maxFiles);
      this.files.clear();
      newest.forEach(([key, file]) => this.files.set(key, file));
      void this.state.update(storageKey, Object.fromEntries(newest));
   }
}
