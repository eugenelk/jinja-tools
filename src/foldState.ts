import { FoldRange } from "./folding";

/** A folded region remembered for a file: its start line and that line's trimmed text. */
export interface SavedFold {
   line: number;
   text: string;
}

/** A contiguous run of visible lines, zero-based and inclusive. */
export interface LineRange {
   start: number;
   end: number;
}

/** A text edit expressed in lines: the replaced lines and the number of line breaks inserted. */
export interface LineChange {
   startLine: number;
   endLine: number;
   insertedBreaks: number;
}

/**
 * Updates the saved folds from what the editor currently shows.
 *
 * The extension API does not expose fold state, but lines hidden inside a fold are
 * missing from the editor's visible ranges. A range whose start line is visible is
 * therefore folded exactly when the line after it is not. Only ranges inside the
 * viewport are judged: folds scrolled out of view, or hidden inside a folded
 * parent, keep their saved state. A range whose last-visible start line has no
 * following line in the viewport is skipped because it cannot be judged.
 *
 * @param saved Folds saved so far.
 * @param ranges Current fold ranges of the document.
 * @param visible Visible line ranges of the editor, in ascending order.
 * @param lineText Returns the text of a document line.
 * @returns The updated folds, sorted by line.
 */
export function updateSavedFolds(
   saved: readonly SavedFold[],
   ranges: readonly FoldRange[],
   visible: readonly LineRange[],
   lineText: (line: number) => string,
): SavedFold[] {
   if (visible.length === 0) {
      return [...saved];
   }

   const first = visible[0].start;
   const last = visible[visible.length - 1].end;
   const isVisible = (line: number): boolean => visible.some((range) => line >= range.start && line <= range.end);
   const folds = new Map(saved.map((fold) => [fold.line, fold.text]));
   const starts = new Set(ranges.map((range) => range.start));

   for (const range of ranges) {
      if (range.start >= first && range.start < last && isVisible(range.start)) {
         if (isVisible(range.start + 1)) {
            folds.delete(range.start);
         } else {
            folds.set(range.start, lineText(range.start).trim());
         }
      }
   }
   for (const line of [...folds.keys()]) {
      if (line >= first && line < last && isVisible(line) && !starts.has(line)) {
         folds.delete(line);
      }
   }

   return [...folds].map(([line, text]) => ({ line, text })).sort((left, right) => left.line - right.line);
}

/**
 * Moves saved folds to follow a text edit.
 *
 * Folds below the edit shift by the number of lines added or removed. Folds that
 * started on a line removed by the edit are dropped.
 *
 * @param saved Folds saved so far.
 * @param change The edit, in lines of the document before the edit.
 */
export function shiftSavedFolds(saved: readonly SavedFold[], change: LineChange): SavedFold[] {
   const delta = change.insertedBreaks - (change.endLine - change.startLine);
   return saved.flatMap((fold) => {
      if (fold.line > change.endLine) {
         return [{ ...fold, line: fold.line + delta }];
      }
      return fold.line > change.startLine ? [] : [fold];
   });
}

/**
 * Finds the start lines of the current fold ranges that correspond to saved folds.
 *
 * A saved fold matches the range starting on its line when that line still has the
 * same text. Otherwise the nearest range whose start line has the same text is
 * used, which keeps folds attached to their code after the file was edited
 * outside the editor. Folds that match nothing are ignored.
 *
 * @param saved Folds to restore.
 * @param ranges Current fold ranges of the document.
 * @param lineText Returns the text of a document line.
 * @returns Unique range start lines to fold, in ascending order.
 */
export function resolveSavedFolds(
   saved: readonly SavedFold[],
   ranges: readonly FoldRange[],
   lineText: (line: number) => string,
): number[] {
   const taken = new Set<number>();
   const textOf = new Map(ranges.map((range) => [range.start, lineText(range.start).trim()]));

   for (const fold of saved) {
      if (textOf.get(fold.line) === fold.text && !taken.has(fold.line)) {
         taken.add(fold.line);
         continue;
      }

      const nearest = ranges
         .filter((range) => textOf.get(range.start) === fold.text && !taken.has(range.start))
         .sort((left, right) => Math.abs(left.start - fold.line) - Math.abs(right.start - fold.line))[0];
      if (nearest) {
         taken.add(nearest.start);
      }
   }
   return [...taken].sort((left, right) => left - right);
}
