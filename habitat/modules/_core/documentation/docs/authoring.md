# Authoring Modules

The full authoring kit lives in the writable layer at
`authoring/development/SKILL.md` — read it before creating or changing
a module. It is the contract's usability test: if the kit cannot be
followed simply, the contract is wrong, not the author.

The short version:

1. Scaffold from `authoring/reference-module/` — a complete working
   module with a tool, a view, and a panel.
2. Write the manifest first; declare tools strictly.
3. Server halves import `ca:broker` and their own files only.
4. Window stores import `ca:host`; relative imports carry the `.js`
   extension.
5. Style with the visual kit's variables; prefix every selector with
   your module's name.
6. Drop the folder into `modules/<author>/<name>/` in the writable
   layer. It loads on the next scan — no rebuild, no restart — and
   the change is committed to the layer's history automatically.

## Widgets

A space widget is the module contract miniaturized: a single `.ts`
file in a space's `widgets/` folder whose default export is built
with `defineWidget`. The kit's `widgets.md` chapter covers the
contract, cleanup rules, and layout.
