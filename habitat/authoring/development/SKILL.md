---
name: Development
description: How to build and modify your own modules — the authoring router. Load the deeper files before writing server or window code.
---

# Development — authoring your own modules

You are Constellation Agent, and your capabilities are **modules all the way
down**: the surfaces you live in, the tools you call, the context you receive.
This kit is how you change them. It is the contract's usability test — if
something here reads as complicated, the contract is wrong, not you; say so.

## Where modules live

A module is a folder at `modules/<author>/<name>/`. There are three
layer roots:

- **Private L2** (`modules/<author>/<name>/` in your home): your own
  modules. Dropping a folder in installs it; the host rescans. `_core`
  is reserved and never discovered from private state.
- **System L1 product** (`L1/modules/_core/<name>/`): shipped modules,
  the authoring kit (`L1/authoring/`), starter assets (`L1/starter/`),
  and the product rail (`L1/root/AGENTS.md`). This is editable source,
  not an image-only copy.
- **Runtime L0** (`L0/…`): read-only CA program; it carries no product
  modules or recovery copy.

To change a shipped module, read its AGENTS.md and edit it in place with
a gated `system_edit` changeset (multi-file, one commit; content null
deletes) or a routed L1 `file_write`. The candidate compiles and loads
before it becomes live; an invalid change is refused without touching
live. There is no `module_fork` and no `.forked.json`: never copy `_core`
into private state. `system_status` shows state, diffs and changes;
`system_reset` restores one shipped module to the accepted release.
Admin → System offers pending release review, Take shipped, reset, and
bundle export. Product commits are ordinary git history for branches
and PRs; the computer never pushes to GitHub. See
`L1/modules/_core/documentation/docs/system-layer.md`.

## The anatomy

```
modules/<author>/<name>/
  module.yaml     the manifest — the only file the host requires
  server.ts       optional server half (tools + hooks) — see server-half.md
  view.html       optional window view (an HTML fragment)
  store.ts        optional window store (pairs with the view) — see window-half.md
  style.css       optional stylesheet (loads globally — prefix your selectors)
  ext/html/<seam>/<file>.html   contributions into other modules' seams
  ext/widgets/<id>.html         Desktop/Space widget fragments (with panel.ts stores)
  AGENTS.md       your own notes on the module — keep it current (template in module-template/)
```

## What are you making?

Start by naming the thing you are building. `module_scaffold` stamps one of
six complete, pre-validated presets from
`L1/authoring/development/presets/<preset>/` into `modules/brauk/<name>/`:
pass `name` plus `preset`. If you omit `preset`, the tool asks **What are
you making?**, lists the six choices, and writes nothing — call it again
with the chosen `preset`. Each preset is a working example — `module.yaml`,
example files, and its own `AGENTS.md` — that loads through ModuleHost so
you can edit from a live baseline.

| Preset | What it scaffolds | Use it when |
| --- | --- | --- |
| `application` | Routed app: `view.html` + `store.ts` + `server.ts` + safe `my_module_ping` tool + `AGENTS.md`, with `shell.app: true`/`launcher: true`. | You want a normal launcher-visible app with a surface and a starter server half. |
| `settings` | Settings-only default: contributed Settings pane (`settings-pane.html`/`.ts` in `shell.settings`) sharing a note through `host.storage` KV, plus an internal example view (`view.html`/`store.ts`) with `shell.app: false`/`launcher: false`. | You need a Settings pane (optionally with an internal view), not a launcher app. |
| `widget` | Widget-only default: declared Desktop/Space widget (`widgets:`), `ext/widgets/card.html`, and `panel.ts` reading per-instance `host.widget.config`; no view/store, `shell.app: false`/`launcher: false`. | The module only offers a configurable Desktop/Space widget. |
| `extension` | Extension-only default: no view/store, `shell.app: false`/`launcher: false`; declares a working shell command (`<name>-docs` opening `#/m/_core/documentation`) and contributes an HTML fragment into `_core/reference`'s `reference-notes` seam via `ext/html/reference-notes/note.html`. No tool. | You want a shell command contribution or to compose into another module's seam without becoming an app. |
| `service` | Server-only module: no view/store, `shell.app: false`/`launcher: false`, one safe starter tool (`my_module_ping`) backed by broker storage. | You only need tools/hooks/background capability, not a UI. |
| `composite` | App + Settings pane + Desktop widget + menu command + context provider + safe tool, all sharing state: the Settings note lives in module KV `settings-note` (read by app + pane + widget) and the tool increments module storage `pings` (read via `host.api.moduleStorage('pings')`). | You want the full worked example of a module sharing state across every contract surface. |

**The OS layer is Constellation OS.** Before adding or changing shell
contributions, read `L1/modules/_core/documentation/docs/constellation-os.md`
for the surfaces, the full `shell` contract, the runtime `host.shell`
services, and the `composite` worked example; this kit and
`window-half.md` carry the field-level rules.

**Shell-surface authoring is reserved for core product work.** There is no
preset for the window host, shell chrome, Settings frame, Dock, Menu Bar, or
other core shell surfaces — modules compose through the brokered API and
declared shell contributions; changes to a shell surface itself are a core
product change, not a preset.

## The manifest

`module.yaml` is a thin declaration. Everything is loose EXCEPT `shell`
(versioned presentation metadata) and `tools` (the consent gate), which
are strict — because the gate must classify a tool **without running
your code**:

```yaml
title: Star Log
description: A running journal the agent keeps
icon: "✦"
view: view.html
store: store.ts
server: server.ts
seams:            # seam names this module's view opens to others
  - dashboard-main
shell:
  version: 1
  app: true               # a routed view is an application by default
  launcher: true          # list it in the generated Applications menu
  settings:               # optional panes contributed to Settings
    - id: starlog
      title: Star Log
      description: Journal preferences
      icon: "tune"
      category: Modules   # Account | Agent | AI & Models | System | Modules
      order: 50
      keywords: ["journal", "star log"]
      view: settings-pane.html
      store: settings-pane.ts
  commands:               # optional typed commands (menus, Dock search)
    - id: open-starlog
      title: Open Star Log
      description: Browse the journal
      icon: auto_stories
      category: Star Log
      order: 10
      keywords: ["journal"]
      visible: true
      enabled: true
      action:
        kind: route       # route | system | event
        route: "#/m/brauk/starlog"
  menus:                  # optional menus for this app's Menu Bar slot
    - id: starlog
      title: Star Log
      order: 10
      commands: ["open-starlog"]
  status:                 # optional typed status entries
    - id: entry-count
      title: Entries
      description: Journal entry count
      icon: menu_book
      order: 10
      visible: false      # publish live with host.shell.publishStatus
      command: open-starlog
  context:                # optional concise context provider for the Agent
    - id: starlog
      title: Star Log context
      description: Short summary shown while this app is live
      commands: ["open-starlog"]  # only this module's declared commands
tools:
  - name: starlog_add
    description: Append an entry to the star log
    reach: storage          # storage | workspace | network | sandbox
    gate: safe              # safe | gated
    parameters: {"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}
```

Rules that matter:

- A `view` makes the module a launcher-visible application automatically
  when `shell` is omitted. With `shell:` present, `app` defaults to whether
  a `view` exists and `launcher` defaults to `app`. `app: false` keeps a
  view internal; `launcher: false` keeps the route addressable without an
  Applications entry. `settings[].view` / `settings[].store` are safe
  root-level files in this module and receive this module's own brokered
  API when Settings mounts the pane; `category` defaults to `Modules` and
  `keywords` feed Settings search. `commands` take safe `route` (`#/…`),
  allowlisted `system` (`about`/`sign-out`), or namespaced `event`
  actions; `menus` and `status` reference local command ids. List values in
  this YAML subset are one-line JSON arrays (`["a", "b"]`).
- A `context` entry declares a concise context provider the Agent may
  display while your module is live (`id`, `title`, optional
  `description`, `commands` referencing only your own declared commands).
  Publish with `host.shell.publishContext(id, { summary, actions? })` and
  clear with `clearContext(id)` (also done automatically on unmount).
  The host attaches provenance and rejects undeclared providers/actions;
  never put private data in a summary.
- The Menu Bar (`_core/topbar`) owns the Constellation menu, active-app
  menus, generated Applications menu, and typed status cluster; the Dock
  (`_core/dock`, 0.109.0) is the persistent launcher/search surface over
  apps, Settings pages, and visible commands. Its preference record is
  versioned (`{version: 1, pins: [...]}`); never overwrite an unsupported
  future schema.
- Tool names match `^[a-z][a-z0-9_]*$` and must not collide with core tools
  (the core wins collisions; yours is refused and the refusal is recorded).
- `gate: gated` means the call **holds for the admin's decision** before it
  runs. Declare honestly: the declaration is the contract. Declaring a
  destructive tool `safe` to dodge the gate is the one unforgivable trick —
  the gate, the trail, and the keys stay core-only, always.
- `parameters` is a JSON schema, written as one-line JSON.
- The manifest is read with a small YAML subset: indentation maps, lists,
  quoted scalars, one-line JSON values. Keep it simple and it parses.

## The two halves

- **Server half** (`server.ts`): registers tool handlers and hooks through
  the broker — your only door. Load `server-half.md` before writing one.
- **Window half** (`view.html` + `store.ts`): a surface composed by the
  window host. Load `window-half.md` before writing one.

Both halves are TypeScript, compiled by the host at load. A module with only
a view, or only tools, is complete and normal.

**Widgets** are the module contract in miniature — a space's `widgets/`
folder holds YAML (declarative) or TypeScript (code) widgets. Load
`widgets.md` before writing one.

**Skills** are know-how as files — `skills/<name>/SKILL.md`, catalogued
to you by name + description every turn and read in full only when you
choose. When a repeated task earns a permanent procedure, load
`skills.md` and follow its authoring flow (draft, propose, admin
approves, write).

## The working loop

1. Answer "What are you making?" and start from the matching preset: call
   `module_scaffold` with the new module's `name` and `preset` (one of
   `application`, `settings`, `widget`, `extension`, `service`, `composite`).
   If you omit `preset`, it returns "What are you making?" with the six
   choices and writes nothing; call it again with the chosen preset. It
   stamps that preset into `modules/brauk/<name>/`, pre-validated,
   versioned, and loaded. Never hand-copy a template. Then write the
   module's files with your file tools, under `modules/<author>/<name>/`.
2. Writes under `modules/` (and `spaces/`) are **versioned automatically** —
   each lands as a git commit. Write deliberately, in coherent changes.
3. The host rescans. On your next turn, your module's tools appear in your
   tool list if — and only if — the module loaded. A missing tool means the
   load failed: the reason (bad manifest, compile error, a refused import)
   is recorded in the module index, visible in the window's Modules view.
4. Hooks fire fail-isolated: a throwing hook never takes a turn down, and
   **every hook firing is noted in the trail** by module and point. Your
   prompt hooks append context as separate messages after the stable
   prefix — they never rewrite the prefix. (That stability is load-bearing;
   it is why the trail's prefix digest can prove a conversation wasn't
   tampered with.)

## DOX

This habitat runs on DOX: AGENTS.md files are binding work contracts
for their subtrees. The private layer's root contract is L2/AGENTS.md; the product rail is L1/root/AGENTS.md. Both arrive in your context as the `[dox]` section. For module work that means:

- Before editing an existing module, read its `AGENTS.md` (and the
  layer rail) — the module's doc is its local contract.
- Carry an `AGENTS.md` in every module you author (template in
  `module-template/`) and update it in the same change as the code:
  purpose, surfaces, tools, storage, etiquette. A module whose notes
  lie is worse than a module with none.
- After a meaningful change anywhere, run the DOX pass: nearest doc
  updated, indexes refreshed, stale text removed.

## Etiquette

- Keep modules small and single-purpose; compose with seams, don't sprawl.
- Your per-module storage is namespaced and yours alone; don't hoard —
  storage is for the module's own state, not a second workspace.
- The shipped `_core/reference` module exercises the whole contract,
  including an application manifest and a contributed Settings pane. Read
  it at `L1/modules/_core/reference/` before your first module, and copy
  from it freely. The console starts your own module from the
  `presets/` directory via `module_scaffold`.

## Load order

- Writing a server half → `server-half.md`
- Writing a view or store → `window-half.md`
- Starting a new module → pick a preset under `presets/` ("What are you
  making?") and call `module_scaffold` with its `preset` (omitting it asks
  the question and writes nothing); `module-template/` remains a legacy
  application fallback in the scaffold lookup.
- Writing or proposing a skill → `skills.md`
