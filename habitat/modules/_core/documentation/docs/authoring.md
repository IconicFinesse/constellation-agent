# Authoring Modules

The full authoring kit lives in editable product source at
`L1/authoring/development/SKILL.md` — read it before creating or changing
a module. It is the contract's usability test: if the kit cannot be
followed simply, the contract is wrong, not the author.

Constellation OS is the operating-system layer modules plug into — Menu
Bar, Dock, Desktop, Spaces, Settings, and Agent. Read
[Constellation OS](docs/constellation-os.md) for its surfaces, the
`shell` contract, the runtime `host.shell` services, and the worked
example before declaring OS contributions.

## What are you making? — authoring presets

`module_scaffold` starts a new private module in `modules/brauk/<name>/`.
It asks **What are you making?** and scaffolds one of six complete,
pre-validated presets from `L1/authoring/development/presets/<preset>/`.
Pass `name` plus `preset`; if `preset` is omitted the tool returns the
**What are you making?** question with the six choices and writes nothing
— call it again with the chosen `preset`. Each result is checked with the
loader's own manifest validator, written as a versioned private changeset,
and loaded live:

| Preset | What it scaffolds |
| --- | --- |
| **application** | Routed app: `view.html`, `store.ts`, `server.ts`, and a safe `my_module_ping` tool (`app: true`, `launcher: true`) |
| **settings** | Settings-only: contributed Settings pane (`shell.settings`) sharing a note through `host.storage` KV, plus an internal example view (`view.html`/`store.ts`) with `app: false`, `launcher: false` |
| **widget** | Widget-only: Desktop/Space widget (`widgets:`, `ext/widgets/card.html`, `panel.ts` reading per-instance `host.widget.config`), no view/store, `app: false`, `launcher: false` |
| **extension** | Extension-only: no view/store, `app: false`, `launcher: false`; declares a shell command to `#/m/_core/documentation` and contributes a fragment into `_core/reference`'s `reference-notes` seam |
| **service** | Server-only module (no view/store, `app: false`, `launcher: false`) with one safe storage-backed tool |
| **composite** | App + Settings pane + Desktop widget + menu command + context provider + safe tool, sharing state across surfaces |

The preset supplies the initial declaration; capabilities stay
extensible later. Shell-surface authoring (window host, shell chrome,
Settings frame, Dock, Menu Bar) belongs to core product work and has no
private preset. The shipped `_core/reference` module is the worked
composite example: an app, Settings pane, configurable Desktop widget,
route commands, active-app menu, context provider, and the
`reference_ping` tool whose storage counter the app, pane, and widget all
read (alongside the shared Settings KV note).

## Presentation & Integration (non-destructive)

Private modules expose **Presentation & Integration** editing in Admin →
Modules. The flow changes only presentation booleans in that private
module's `module.yaml`:

- `shell.app` — show or hide the module as an application; the view stays
  on disk (`app: false` keeps a view internal).
- `shell.launcher` — show or hide it in the generated Applications menu
  and Dock search; it requires `shell.app`. The stable route remains
  addressable either way.
- `visible` / `enabled` flags of already-declared shell commands.

Module cards show capability badges derived from live module info (App,
Settings, Widgets, Commands, Context, Service). **Add capability**
actions generate only missing files and append declarations:

- **Add Settings pane** — writes `settings-pane.html` + `settings-pane.ts`
  and appends a `shell.settings` pane with a shared module KV note.
- **Add widget** — writes `ext/widgets/card.html` + `panel.ts` and appends
  a `widgets:` declaration with per-instance config.
- **Add menu & command** — appends an `open` route command and active-app
  menu for a module with a view (refuses clearly without a view).
- **Add background service** — writes `server.ts` with one safe starter
  storage tool and appends `server` + `tools`.

Every add validates the complete candidate manifest before writing, uses
new-file-only writes (`wx`) and an atomic `module.yaml` replace, refuses
overwrites/conflicts (409) and shipped `_core` (403), versions every new
file plus `module.yaml`, and rescans the host. Nothing is deleted; source,
existing declarations, tools, widgets, Settings panes, commands, and
private module data are untouched. A module with no explicit `shell` block
reports that its presentation is derived from its routed view and the
first save writes explicit flags. Shipped `_core` modules are refused by
this flow — edit them in place at `L1/modules/_core/<name>/` with a gated
`system_edit` changeset (or routed single-file L1 write), never as a
private fork.

## The short version

1. Start with `module_scaffold` and the preset matching what you are
   making (omitting `preset` asks **What are you making?** and writes
   nothing until you pass one), or read the complete working
   `_core/reference` composite.
2. Write the manifest first; declare the versioned `shell` presentation
   contract and tools strictly (apps, Settings panes, commands, menus,
   status, context). The Dock searches declared apps, Settings pages, and
   commands; its pins/order are module KV at schema version 1, and an
   unsupported future schema is ignored without being overwritten.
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
with `defineWidget`, or a declarative YAML widget. A module can also
offer reusable Desktop/Space widgets through `module.yaml`'s `widgets:`
and `ext/widgets/<id>.html`. The kit's `widgets.md` chapter covers both
contracts, cleanup rules, instances, and layout. See also
[Migration and Troubleshooting](docs/migration-and-troubleshooting.md)
for load failures and upgrade paths.
