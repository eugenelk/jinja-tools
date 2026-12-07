import { OutlineKind, OutlineNode } from "./jinjaParser";
import { RenderTarget } from "./renderTarget";

/** What the Outline view shows. */
export type OutlineMode = "all" | "jinja" | "target";

/** Which part of the template an outline symbol comes from. */
export type OutlineOrigin = "jinja" | "target";

/** Which outline items an expand or collapse command applies to. */
export type OutlineScope = "all" | OutlineOrigin;

/** A key press on the focused row of the Outline tree: expand it, or move to the next visible row. */
export type OutlineTreeStep = "expand" | "down";

/** A symbol with a text range, from either the Jinja outline or the render target's own outline. */
export interface RangedNode<T> {
   start: number;
   end: number;
   value: T;
   children: RangedNode<T>[];
}

// Statements that only control flow; they can be hidden to leave macros, blocks, variables and imports.
const controlFlowKinds = new Set<OutlineKind>(["if", "branch", "for", "with", "call", "filter", "autoescape", "trans"]);

/**
 * Decides which outlines a document gets.
 *
 * A template whose render target is `text` has no target language, so it only has the
 * Jinja outline, whatever the mode. Otherwise the mode picks the Jinja outline, the
 * render target's own outline, or both.
 *
 * @param mode The mode chosen in the Outline view toolbar.
 * @param target The template's render target.
 * @returns Which of the two outlines to include.
 */
export function selectOutlineParts(mode: OutlineMode, target: RenderTarget): { jinja: boolean; standard: boolean } {
   if (target === "text") {
      return { jinja: true, standard: false };
   }
   return { jinja: mode !== "target", standard: mode !== "jinja" };
}

/**
 * Plans how to expand or collapse selected items of the Outline tree.
 *
 * VS Code lets an extension collapse or expand the whole Outline tree, but not single
 * items. What it does allow is key presses on the focused row. So the plan assumes the
 * tree was just collapsed, so only the roots are visible, and walks the visible rows in
 * order, expanding the ones that should end up open:
 *
 * - Expanding a scope opens every item of that origin, plus the items of the other origin
 *   that contain such an item, so the opened items can be seen.
 * - Collapsing a scope opens everything except the items of that origin, which stay closed.
 * - Collapsing everything needs no walk, so the plan is empty.
 *
 * @param roots The tree as the Outline shows it, in the order it shows it.
 * @param scope Which items the command is about.
 * @param expand True to expand the scope, false to collapse it.
 * @returns Key presses in order: `expand` on the focused row, `down` to the next visible row.
 */
export function planOutlineExpansion<T extends { origin: OutlineOrigin }>(
   roots: readonly RangedNode<T>[],
   scope: OutlineScope,
   expand: boolean,
): OutlineTreeStep[] {
   if (!expand && scope === "all") {
      return [];
   }

   const holdsScope = (node: RangedNode<T>): boolean => node.value.origin === scope || node.children.some(holdsScope);
   const isOpen = (node: RangedNode<T>): boolean =>
      node.children.length > 0 && (expand ? scope === "all" || holdsScope(node) : node.value.origin !== scope);

   const steps: OutlineTreeStep[] = [];
   let rows = 0;
   const visit = (node: RangedNode<T>): void => {
      if (rows > 0) {
         steps.push("down");
      }
      rows += 1;
      if (isOpen(node)) {
         steps.push("expand");
         node.children.forEach(visit);
      }
   };
   roots.forEach(visit);
   return steps;
}

/**
 * Removes the items of hidden symbol kinds, as the Outline view does for the `outline.show*`
 * settings: a hidden item disappears and its visible descendants move up to its place.
 *
 * @param nodes Outline tree.
 * @param isHidden Decides whether an item is hidden.
 */
export function hideItems<T>(nodes: readonly RangedNode<T>[], isHidden: (node: RangedNode<T>) => boolean): RangedNode<T>[] {
   return nodes.flatMap((node) => {
      const children = hideItems(node.children, isHidden);
      return isHidden(node) ? children : [{ ...node, children }];
   });
}

/**
 * Removes control-flow statements (`if`, `for`, `with`, `call`, `filter`, `autoescape`,
 * `trans` and their `elif`/`else` branches) from the Jinja outline. What they contain
 * stays and moves up a level.
 *
 * @param nodes Outline nodes of a template.
 * @param includeControlFlow Whether to keep control-flow statements.
 */
export function filterControlFlow(nodes: readonly OutlineNode[], includeControlFlow: boolean): OutlineNode[] {
   return includeControlFlow ? [...nodes] : nodes.filter((node) => !controlFlowKinds.has(node.kind));
}

/**
 * Builds one outline tree from symbols of different sources by nesting them by range.
 *
 * A symbol becomes a child of the smallest symbol whose range contains it, whichever
 * source it came from, so a macro that contains JSON members, or JSON members that
 * contain a `{% for %}` block, nest naturally. Input hierarchy is ignored; each node's
 * range alone decides. Among equal ranges the earlier input comes first and is the
 * parent. A symbol that only partly overlaps another, which can happen when a Jinja
 * block starts inside one JSON value and ends outside it, is attached to the smallest
 * symbol that fully contains it.
 *
 * @param nodes Symbols of all sources, in any order; their `children` are not used.
 * @returns The roots of the merged tree, in document order.
 */
export function mergeByContainment<T>(nodes: readonly RangedNode<T>[]): RangedNode<T>[] {
   const ordered = nodes
      .map((node, index) => ({ node: { ...node, children: [] as RangedNode<T>[] }, index }))
      .sort((left, right) => left.node.start - right.node.start || right.node.end - left.node.end || left.index - right.index)
      .map((entry) => entry.node);

   const roots: RangedNode<T>[] = [];
   const open: RangedNode<T>[] = [];

   for (const node of ordered) {
      while (open.length > 0 && open[open.length - 1].end <= node.start) {
         open.pop();
      }

      let parentIndex = open.length - 1;
      while (parentIndex >= 0 && open[parentIndex].end < node.end) {
         parentIndex -= 1;
      }

      if (parentIndex >= 0) {
         open[parentIndex].children.push(node);
         open.length = parentIndex + 1;
      } else {
         roots.push(node);
         open.length = 0;
      }
      open.push(node);
   }
   return roots;
}
