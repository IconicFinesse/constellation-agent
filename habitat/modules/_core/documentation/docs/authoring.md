# Authoring Modules

The full authoring kit lives in editable product source at
`L1/authoring/development/SKILL.md` — read it before creating or changing
a module. It is the contract's usability test: if the kit cannot be
followed simply, the contract is wrong, not the author.

The short version:

1. Start with `module_scaffold` for a new private module (it stamps the
   authoring kit's template, already set up as an app), or read the
   complete working `_core/reference` module, which includes a tool, a
   view, an application manifest, and a contributed Settings pane.
2. Write the manifest first; declare the versioned `shell` presentation
   contract and tools strictly (apps, Settings panes, commands, menus,
   status). The Dock searches declared apps, Settings pages, and commands;
   its pins/order are module KV at schema version 1.
3. Server halves import `ca:broker` and their own files only.
4. Window stores import `ca:host`; relative imports carry the `.js`
   extension.
5. Style with the visual kit's variables; prefix every selector with
   your module's name.
6. Drop the folder into private `modules/<author>/<name>/` in L2, or
   edit a shipped module in place at `L1/modules/_core/<name>/` through
   a gated `system_edit` changeset. Private modules load on the next
   scan; product changes validate and commit before activating. Shipped
   modules are never copied into L2 as forks.

## Widgets

A space widget is the module contract miniaturized: a single `.ts`
file in a space's `widgets/` folder whose default export is built
with `defineWidget`. The kit's `widgets.md` chapter covers the
contract, cleanup rules, and layout.
