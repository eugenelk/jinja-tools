# Jinja Tools for Visual Studio Code

Jinja Tools adds syntax highlighting for Jinja templates using the default
delimiters documented by [Jinja](https://jinja.palletsprojects.com/en/stable/).
It highlights statements (`{% ... %}`), expressions (`{{ ... }}`), comments
(`{# ... #}`), whitespace control, common built-in filters and tests, and HTML
content in templates.

## File patterns

Files ending in `.jinja` are recognized by default. To associate other file
extensions or patterns with Jinja, add them to **Jinja Tools: File Patterns** in
VS Code settings:

```json
{
   "jinjaTools.filePatterns": [
      "*.jinja",
      "*.j2",
      "*.html.jinja"
   ]
}
```

The extension applies the Jinja language mode to matching files when they are
opened. File patterns are matched against the file name, not its directory.

## Jinja explanations

Hover over a Jinja keyword, filter, test, or operator to see a short
context-sensitive explanation and a link to the official documentation. You can
also right-click in a Jinja expression and choose **Jinja Tools: Explain Jinja
Token**; the popup includes an action to open the documentation.
The first Jinja template opened in an extension installation triggers one
background fetch of the official documentation. Descriptions are persisted and
used synchronously for instant hovers. Later template opens do not trigger
another request; network or parsing failures are recorded and silently use the
bundled descriptions. Template-specific context remains local.
For literal `{% import "..." as ... %}` and
`{% from "..." import ... %}` statements, the first right-click menu option
opens the imported template, resolving paths relative to the current file and
workspace folders.
Template variables introduced by `set`, `for`, `with`, macros, and imports are
identified in hovers. Use VS Code's standard **Go to Definition** (`F12`) on a
reference to navigate to its declaration; imported macro names navigate to the
macro definition in the imported template when it can be found. The editor
right-click menu also provides **Go to Jinja Variable Definition**, including
for symbols imported from another template.
Standard `loop` attributes such as `loop.last` are highlighted and explained
with their surrounding loop context. Dotted attribute chains such as
`user.profile.email` are highlighted and treated as a single hover target.

Whitespace-control markers also have hovers. A `-` marker strips whitespace
before or after its tag. On block tags, `{%+` disables `lstrip_blocks` for that
tag, and `+%}` disables `trim_blocks` after it; these plus markers only change
behavior when the corresponding option is enabled by the rendering application.
By default, Jinja preserves whitespace except for one trailing newline at the
end of rendered output.

Built-in filters are identified and described. Other filters are labeled as
custom. To provide a project-specific description for a custom filter, add it
to **Jinja Tools: Custom Filter Descriptions**:

```json
{
   "jinjaTools.customFilterDescriptions": {
      "format_currency": "Formats a number as a localized currency string."
   }
}
```

## Development

- Run `npm install` to install the development dependencies.
- `npm test` compiles the extension and runs its unit tests.
- `npm run package` creates `_release/jinja-tools.vsix`.
- Use the **Run Extension** launch configuration to start an Extension
  Development Host.

The syntax grammar follows the default Jinja syntax. Applications can customize
Jinja delimiters, and those non-default delimiters are not recognized by this
grammar.
