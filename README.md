<p align="center">
   <img src="media/jinja-tools-icon-256.png" alt="Jinja Tools icon" width="128">
</p>

# Jinja Tools for Visual Studio Code

**Jinja Tools** extension adds syntax highlighting, completion, basic error parsing and **Outline** view for [Jinja](https://jinja.palletsprojects.com/en/stable/) templates.

# Contents

- [Features](#features)
  - [JINJA Template Editor](#jinja-template-editor)
  - [Folding](#folding)
  - [Autocomplete](#autocomplete)
  - [Jinja Documentation](#jinja-documentation)
  - [JINJA Outline View](#jinja-outline-view)
  - [Problems and Diagnostics](#problems-and-diagnostics)
- [Debugging](#debugging)
- [Settings](#settings)
  - [File Patterns](#file-patterns)
  - [Custom Filter Descriptions](#custom-filter-descriptions)
  - [Outline: Control Flow](#outline-control-flow)
  - [Outline: Jinja Marker](#outline-jinja-marker)
  - [Diagnostics: Enabled](#diagnostics-enabled)

# Features

## JINJA Template Editor

[JINJA](https://jinja.palletsprojects.com/) syntax highlighting.

![Jinja syntax highlighting in a JSON template](https://raw.githubusercontent.com/eugenelk/jinja-tools/main/media/coloring.gif)

Use VS Code's standard **Go to Definition** (`F12`) on a reference to navigate to its declaration; imported macro names navigate to the macro definition in the imported template when it can be found. The editor right-click menu also provides **Go to Jinja Variable Definition**, including for symbols imported from another template.

## Folding

![Folding and unfolding Jinja blocks in the editor](https://raw.githubusercontent.com/eugenelk/jinja-tools/main/media/folding.gif)

[Jinja](https://jinja.palletsprojects.com/) templates fold in the editor margin and with the standard folding commands:

- Multi-line tags: `{% ... %}`, `{{ ... }}` and `{# ... #}` that span several lines. The last line of a multi-line `{% ... %}` statement stays visible.
- Blocks: the lines between a block tag and its `end` tag, for `if`, `for`, `macro`, `call`, `block`, `filter`, `with`, `autoescape`, `trans`, and block `set`. `elif` and `else` split an `if` or `for` block into one fold per branch. The opening and closing tags stay visible, and the content of `raw` blocks is ignored.
- Indentation: text around the tags, such as HTML or JSON, folds by indentation
  as it does without the extension. [Jinja](https://jinja.palletsprojects.com/) ranges take priority when both start
  on the same line.

**Fold All Jinja Blocks** and **Unfold All Jinja Blocks** are available from the editor title toolbar, the editor right-click menu, and the Command Palette. They fold or unfold only the [Jinja](https://jinja.palletsprojects.com/) constructs above; HTML, XML, and JSON regions keep whatever fold state they currently have.

Folded regions are remembered per file and restored when the file is opened again, including in a later VS Code session. This covers every fold in a [Jinja](https://jinja.palletsprojects.com/) file, whichever of the sources above created it. The extension remembers the most recently used 200 files. Each fold is stored with the text of its first line, so it stays attached to the right code if the file is edited, or changed outside the editor, while closed.

## Autocomplete

![Autocomplete for Jinja filters, variables, and macros](https://raw.githubusercontent.com/eugenelk/jinja-tools/main/media/autocomplete.gif)

Suggestions open as you type inside `{{ ... }}` and `{% ... %}`, or on demand with `Ctrl+Space`. The suggestion list can show a documentation panel beside it that follows the highlighted item: press `Ctrl+Space` again while the list is open, or select the `>` icon, to expand it. VS Code remembers this setting. The panel shows the same content as the hover would show for that token in place, including the expression a filter would be applied to.

- After a `|` (including when the pipe ends the previous line), every standard [Jinja](https://jinja.palletsprojects.com/) filter is suggested together with the custom filters that are available. Custom filters come from **Jinja Tools: Custom Filter Descriptions** and from filters already used in the current template, so a filter supplied by your application only needs to be used or listed once.
- In other expression positions, the template variables defined earlier in the file by `set`, `for`, `with`, macros, and imports are suggested.
- Variable  suggestions do not track block scope, so a `for` loop variable can be suggested after its loop has ended.

## Jinja Documentation

![Hover tooltips explaining Jinja constructs in context](https://raw.githubusercontent.com/eugenelk/jinja-tools/main/media/tooltip.gif)

Hover over a [Jinja](https://jinja.palletsprojects.com/) keyword, filter, test, or operator to see a short context-sensitive explanation and a link to the official documentation. You can also right-click in a [Jinja](https://jinja.palletsprojects.com/) expression and choose **Jinja Tools: Explain Jinja Token**; the popup includes an action to open the documentation.

The first [Jinja](https://jinja.palletsprojects.com/) template opened in an extension installation triggers one background fetch of the official documentation. Descriptions are persisted and used synchronously for instant hovers. Later template opens do not trigger another request; network or parsing failures are recorded and silently use the bundled descriptions. Template-specific context remains local. For literal `{% import "..." as ... %}` and `{% from "..." import ... %}` statements, the first right-click menu option opens the imported template, resolving paths relative to the current file and workspace folders.

Built-in filters are identified and described. Other filters are labeled as custom and have no official documentation link. To provide a project-specific description for a custom filter, add it to **Jinja Tools: Custom Filter Descriptions**:

```json
{
   "jinjaTools.customFilterDescriptions": 
   {
      "format_currency": "Formats a number as a localized currency string."
   }
}
```

## JINJA Outline View

![Filtering, collapsing, and expanding the Jinja Outline](https://raw.githubusercontent.com/eugenelk/jinja-tools/main/media/outline.gif)

The Outline view, breadcrumbs and **Go to Symbol in Editor** (`Ctrl+Shift+O`) work for [Jinja](https://jinja.palletsprojects.com/) templates.

**Jinja Outline.** 

Macros (with their parameters), `block`s, `set` variables, and `import`, `from`, `include` and `extends` statements, nested by where they sit in the template. Every [Jinja](https://jinja.palletsprojects.com/) item starts with a `[J]` marker, so it can be told from the render target's own symbols, and keeps the icon of its statement. Change the marker, or leave it empty, with **Jinja Tools: Outline: Jinja Marker**. 

**Render Target.** 

The filename can identify what a template renders to. For example, `config.json.jinja` has the `json` target, `module.cpp.jinja` has the `cpp` target, and `rules.mk.jinja` has the `make` target. The identifier is the part between `.jinja` file extension and the preceding dot. The rest of the filename can contain dots. 

Both `.yaml.jinja` and `.yml.jinja` select YAML. 

For GNU makefiles, `.mk.jinja`, `.mak.jinja` and `.make.jinja` select `make`, and so do `Makefile.jinja`, `makefile.jinja` and `GNUmakefile.jinja`.

The supported targets are `text`, `json`, `html`, `xml`, `yaml`, `h`, `c`, `cpp` (a C header, a C source file and a C++ source file) and `make` (a GNU makefile). Detection is not case sensitive: neither the `target` keyword, the target names, nor the file name (`Module.CPP.JINJA`) have to be lowercase. `_` may stand for `-`, and `c-h`, `c++`, `cxx`, `yml`, `mk`, `mak` and `makefile` are aliases for `h`, `cpp`, `cpp`, `yaml`, `make`, `make` and `make`, respectively.

A template can instead declare its target in a [Jinja](https://jinja.palletsprojects.com/) comment on its own line, usually at the top:

```jinja
{# target:json #}
```

The first directive takes precedence over the filename, including when it says `text` or has an unsupported name. A template without a supported target is `text`; an unsupported directive also gets a warning.

- `text`: the outline holds only the [Jinja](https://jinja.palletsprojects.com/) statements.
- Any other target: the outline holds the [Jinja](https://jinja.palletsprojects.com/) statements and the standard outline of that language, merged by position, so JSON properties nest inside the `for` block that produces them and the other way around.
- `make`: the outline holds the makefile's rules (with their recipes), special targets such as `.PHONY`, variable assignments, `define` blocks, `include` lines, `ifeq`/`ifdef` conditionals with their `else` branches, and `vpath`. 

**Outline View Toolbar**

When a [Jinja](https://jinja.palletsprojects.com/) file is active, the Outline view toolbar adds:

- **Show Jinja and Render Target**, **Show Jinja Only** and **Show Render Target Only**, which choose what the outline holds. The button for the mode that is already active is hidden. Templates with the `text` target always show the [Jinja](https://jinja.palletsprojects.com/) outline.
- **Collapse or Expand Outline**, a menu that collapses or expands items in the
  Outline view: everything, only the [Jinja](https://jinja.palletsprojects.com/) items, or only the render target's items. It only changes the Outline view. Regions in the editor stay as they are. Expanding a scope opens its items, plus the other items that contain them, so they can be seen. Collapsing a scope leaves everything else open and its own items closed.

## Problems and Diagnostics

![Jinja errors and warnings in the editor and Problems panel](https://raw.githubusercontent.com/eugenelk/jinja-tools/main/media/errors.gif)

[Jinja](https://jinja.palletsprojects.com/) problems appear as squiggles in the editor and in the Problems panel. Diagnostics update as you type and can be turned off with **Jinja Tools: Diagnostics: Enabled**.

**Syntax errors** for standard [Jinja](https://jinja.palletsprojects.com/):

- unclosed `{{`, `{%`, `{#` tags and `raw` blocks, unterminated strings, unbalanced brackets, and unexpected characters such as `&&`; unknown statements, and block statements (`if`, `for`, `macro`, `call`, `block`, `filter`, `with`, `autoescape`, `trans`, block `set`) that are not closed, are closed out of order, or are closed by the wrong `end` tag;
- `elif` or `else` outside an `if` or `for`, `break` or `continue` outside a `for`, repeated block names, and a mismatched `endblock` name;
- statements missing a required part, such as `for` without `in`, `import` without `as`, `from` without names, or `set` without a name;
- empty expressions, a `|` or `.` without a name, a missing operator between two
  values (`{{ a b }}`), and `=` used where `==` was meant.

**Standard filters** are checked for the number of arguments they accept, for example `replace` needs two or three. A name that is one letter away from a standard filter, such as `uper`, gets a warning with the suggested name. Other filters are never reported, because the rendering application supplies them. Names listed in **Jinja Tools: Custom Filter Descriptions** are never reported as misspelled.

**Unused variables** are checked across the file and every template related to it through `extends`, `include`, `import` and `from`, in either direction and anywhere in the workspace. A variable that is set with `{% set %}` but never read is a warning, shown faded.

Variables that are read but never set are not reported. The rendering application supplies most of a template's variables, and the templates cannot show which ones, so they cannot be told apart from mistakes.

**Template paths** are resolved next to the file, in its parent folders, in the workspace folders, and finally by matching the end of the path. A literal template that cannot be found is an error, because rendering would fail with a missing-template error. This applies to `import`, `from`, `include` and `extends`; `{% include "x" ignore missing %}` is exempt, as are templates named by an expression rather than a literal.

# Debugging

Templates rendered by your own Python application can be debugged with the [Python](https://marketplace.visualstudio.com/items?itemName=ms-python.python) and [Python Debugger](https://marketplace.visualstudio.com/items?itemName=ms-python.debugpy) extensions. The Python extension enables breakpoints for files in the `jinja` language mode, which** Jinja Tools** assigns to every file that matches **Jinja Tools: File Patterns**. Its debugger, debugpy, then stops at those breakpoints while Jinja2 renders the template.

Enable [Jinja](https://jinja.palletsprojects.com/) debugging in the application's `.vscode/launch.json`:

```json
{
   "version": "0.2.0",
   "configurations": [
      {
         "name": "Python: Debug app with Jinja templates",
         "type": "debugpy",
         "request": "launch",
         "program": "${workspaceFolder}/app.py",
         "console": "integratedTerminal",
         "jinja": true,
         "justMyCode": true
      }
   ]
}
```

Set breakpoints in the template gutter, start debugging, and run the code path that renders the template.

Template breakpoints are matched by file path, so the template must be loaded from a file, for example by `FileSystemLoader` or `PackageLoader`. Templates created with `Environment.from_string` have no file and cannot stop at breakpoints.

# Settings

The following settings are contributed by Jinja Tools. Open **Preferences: Open User Settings (JSON)** to edit them.

## File Patterns

Files ending in `.jinja` are recognized by default. To associate other file extensions or patterns with [Jinja](https://jinja.palletsprojects.com/), add them to **Jinja Tools: File Patterns** in VS Code settings:

```json
{
   "jinjaTools.filePatterns": [
      "*.jinja",
      "*.j2",
      "*.html.jinja"
   ]
}
```

The extension applies the [Jinja](https://jinja.palletsprojects.com/) language mode to matching files when they are opened. File patterns are matched against the file name, not its directory.

## Custom Filter Descriptions

**Jinja Tools: Custom Filter Descriptions** adds project-specific documentation for custom filters in completion details and hovers. Set it to an object whose keys are filter names and whose values are descriptions. The default is an empty object. Filters in this setting are also excluded from misspelling warnings.

```json
{
   "jinjaTools.customFilterDescriptions": 
   {
      "format_currency": "Formats a number as a localized currency string."
   }
}
```

## Outline: Control Flow

**Jinja Tools: Outline: Control Flow** controls whether [Jinja](https://jinja.palletsprojects.com/) control-flow statements (`if`, `for`, `with`, `call`, `filter`, `autoescape`, and `trans`) appear in the Outline. It defaults to `true`. Set it to `false` to show only macros, blocks, variables, imports, and the render target's structure.

```json
{
   "jinjaTools.outline.controlFlow": false
}
```

## Outline: Jinja Marker

**Jinja Tools: Outline: Jinja Marker** sets the text prefixed to each [Jinja](https://jinja.palletsprojects.com/) item in the Outline, distinguishing it from render-target symbols. It defaults to `[J]`. Set it to an empty string to remove the marker; a colored emoji can be used instead.

```json
{
   "jinjaTools.outline.jinjaMarker": "🟣"
}
```

## Diagnostics: Enabled

**Jinja Tools: Diagnostics: Enabled** controls [Jinja](https://jinja.palletsprojects.com/) diagnostics, including syntax errors, standard-filter argument and spelling checks, missing templates, and unused variables. It defaults to `true`; set it to `false` to turn diagnostics off.

```json
{
   "jinjaTools.diagnostics.enabled": false
}
```
