/**
 * Render targets a template can use. `text` is the default and means no target language.
 * `h`, `c` and `cpp` produce a C header, a C source file and a C++ source file, and `make` a GNU makefile.
 */
export const renderTargets = ["text", "json", "html", "xml", "yaml", "h", "c", "cpp", "make"] as const;

export type RenderTarget = (typeof renderTargets)[number];

/** A render target other than `text`, which is a real language with its own outline. */
export type LanguageTarget = Exclude<RenderTarget, "text">;

/** A template's render target and, when present, its directive's location. */
export interface RenderTargetDeclaration {
   /** The target from the directive or filename, or `text` when no supported target is found. */
   target: RenderTarget;
   /** The name as written in the directive, when the template has one. */
   declared?: string;
   /** Start offset of the directive, when the template has one. */
   start?: number;
   /** End offset of the directive, when the template has one. */
   end?: number;
}

// Other spellings of the targets, compared in lowercase with "_" read as "-".
const aliases = new Map<string, RenderTarget>([
   ["c-h", "h"],
   ["c++", "cpp"],
   ["cxx", "cpp"],
   ["yml", "yaml"],
   ["mk", "make"],
   ["mak", "make"],
   ["makefile", "make"],
   ["gnumakefile", "make"],
]);

// Makefiles that have no extension to name them, such as `Makefile.jinja`.
const makefileName = /^(?:gnu)?makefile\.jinja$/i;

const directive = /^([ \t]*)\{#[ \t]*target[ \t]*:[ \t]*([^\s#}]*)[ \t]*#\}(?=[ \t]*$)/im;

/**
 * Finds the render target from a template directive or filename.
 *
 * The directive is a Jinja comment on its own line, for example `{# target: json #}`.
 * Spaces and tabs around `target`, the colon and the target name are optional.
 * The first directive in the
 * text takes precedence over the filename, even if it is unsupported. Without a
 * directive, the dot-delimited name immediately before `.jinja` in a filename
 * such as `config.json.jinja` identifies the target, and so do `Makefile.jinja` and
 * `GNUmakefile.jinja`. Names are not case sensitive, `_` may
 * be used for `-`, and aliases such as `c++`, `yml`, `mk` and `mak` are accepted. A template
 * without a supported target renders as `text`.
 *
 * @param text Full template text.
 * @param filePath Optional template filename or path, used when no directive is present.
 * @returns The target and, when present, the directive's name and offsets.
 */
export function findRenderTarget(text: string, filePath?: string): RenderTargetDeclaration {
   const match = directive.exec(text);
   if (!match) {
      const filename = filePath?.slice(Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")) + 1);
      const name = filename && (/\.([^.]+)\.jinja$/i.exec(filename)?.[1] ?? (makefileName.test(filename) ? "make" : undefined));
      return { target: name ? resolveTarget(name) ?? "text" : "text" };
   }

   const [, indentation, declared] = match;
   return {
      target: resolveTarget(declared) ?? "text",
      declared,
      start: match.index + indentation.length,
      end: match.index + match[0].length,
   };
}

function resolveTarget(declared: string): RenderTarget | undefined {
   const name = declared.toLowerCase().replace(/_/g, "-");
   return renderTargets.find((target) => target === name) ?? aliases.get(name);
}

/**
 * Returns the file extension that makes VS Code treat a document as the target language.
 *
 * @param target Render target other than `text`.
 * @returns The corresponding file extension, without a leading dot.
 */
export function targetFileExtension(target: LanguageTarget): string {
   return target === "make" ? "mk" : target;
}

/**
 * Returns whether the target is C or C++ code: a C header, a C source file or a C++ source file.
 *
 * @param target Render target other than `text`.
 * @returns Whether the target is `h`, `c` or `cpp`.
 */
export function isCTarget(target: LanguageTarget): boolean {
   return target === "h" || target === "c" || target === "cpp";
}
