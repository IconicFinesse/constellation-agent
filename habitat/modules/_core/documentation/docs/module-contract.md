# The Module Contract

A module is a folder: `modules/<author>/<name>/`. Dropping the folder
in is installing it; the loader scans both roots and the writable
root shadows the shipped one **per file**.

## module.yaml

The manifest is thin. Everything is loose except `shell` (versioned
presentation metadata) and `tools` (the gate must be able to classify a
tool without running module code), which are strict.

- `title`, `icon`, `description` — presentation.
- `view` / `store` — the routed page and its TypeScript store.
- `surfaces` — where the module may mount (`main`, `overlay`).
- `server` — the server half's entry (optional).
- `tools` — declared tools: `name` (`^[a-z][a-z0-9_]*$`), `reach`
  (`storage` | `workspace` | `network` | `sandbox`), `gate`
  (`safe` | `gated`), optional `timeoutMs`.
- `widgets` — Desktop widget types offered to the protected home (0.110.0):
  `id` (`^[a-z][a-z0-9_-]*$`), `title`, optional `description`, optional
  `icon`, optional `spans` (⊆ {1, 2, 4}, default [1]), `multiple` (default
  true), optional `companion` (defaults to whether the module is an
  application), and optional `config` fields (`key`, `label`, `type`:
  `text|textarea|toggle|select|number`, optional `default`, `options` for
  select, `placeholder`, `description`). The fragment lives at
  `ext/widgets/<id>.html`; see *The Desktop*. Legacy `tiles:` declarations
  remain readable and normalize to widgets; declaring both is an error.
- `instances` — Spaces surface instancing (Constellation OS Item 4):
  `multi` (default) allows several surface instances of this module/app in
  one Space (each gets a distinct instance id and config); `singleton`
  refuses a second app placement in the same Space. Any other value is a
  manifest validation error. A module widget with `multiple: false`
  likewise allows one instance per Space.
- `shell` — versioned OS presentation contract (currently version 1);
  the feature map and authoring walkthrough are in
  [Constellation OS](docs/constellation-os.md). See below for the exact
  schema:
  ```yaml
  shell:
    version: 1
    app: true          # build an application for this module's routed view
    launcher: true     # show it in the generated Applications menu and Dock
    settings:
      - id: preferences
        title: Preferences
        description: What this pane configures
        icon: "tune"
        category: Modules      # Settings nav category (default Modules)
        order: 50
        keywords: ["prefs"]    # extra Settings search terms
        view: settings-pane.html
        store: settings-pane.ts
    commands:          # typed commands for menus, Dock search, shortcuts
      - id: open
        title: Open Reference
        description: Open the example app
        icon: open_in_new
        category: General
        order: 10
        keywords: ["example"]
        visible: true
        enabled: true
        action:
          kind: route    # route | system | event
          route: "#/m/_core/reference"
    menus:             # active-app menu contributions (owner module only)
      - id: main
        title: Reference
        order: 10
        commands: ["open"]
    status:            # typed status cluster entries; live via publishStatus
      - id: health
        title: Health
        description: Reference health
        icon: monitor_heart
        order: 10
        visible: false
        command: open
    context:           # concise app context for the Agent (OS Item 5)
      - id: reference
        title: Reference app
        description: Concise summary of this app and its permitted actions
        commands: ["open", "settings"]
```
  `app` defaults to whether a routed `view` exists, and `launcher`
  defaults to `app`. A module with a `view` becomes a launcher-visible
  application automatically; an explicit `app: false` keeps a view
  internal. `launcher: false` keeps the app addressable by its stable
  route without listing it in Applications, Dock More apps, or Dock
  search (the shipped Browser module uses this on the web until a native
  desktop shell can embed a browser). `settings` contributes
  one or more panes to the Settings surface: Settings owns the
  navigation, category, search, header, and failure display, while the
  host mounts the pane's root-level view/store with the CONTRIBUTING
  module's brokered API. `commands` are typed commands with safe
  `route` (`#/…`), allowlisted `system` (`about` or `sign-out`), or
  namespaced `event` actions; Dock search and Menu Bar menus run them
  by stable owner-qualified id and honour `visible`/`enabled`. `menus`
  attach command lists to the owning module's application only; the
  Menu Bar (`_core/topbar`) owns the Constellation menu and generated
  Applications menu. `status` declares typed status entries; owners
  publish live text/tone/visibility with `host.shell.publishStatus`
  and clicking follows the declared command. `context` declares concise
  context-provider summaries the Agent may show while the provider is
  live: each entry has `id`, `title`, optional `description`, and
  `commands` (local ids of that same module's declared commands, which
  are the only actions the summary may offer). At runtime the provider
  publishes `host.shell.publishContext(contextId, { summary, actions? })`;
  the host stamps provenance (owner module, provider title, context id),
  rejects undeclared providers or actions, and removes the summary when
  the provider clears it, unmounts, or becomes unavailable. Providers
  never expose private data: only their summary and permitted command
  ids cross the contract. Shipped products participate too (0.116.0):
  Documentation, Files, Time Travel, Skills and Approvals each declare
  an active-app menu and a concise context provider, wired to their
  store's read-only state and safe navigation commands. A failure marks the module or pane clearly;
  unknown fields, bad versions, bad ids/paths, non-safe routes, unknown
  commands, unknown context fields/providers/commands, and missing files
  are validation errors. `module_scaffold` starts new modules from the
  selected authoring preset (`application` scaffolds an explicit
  launcher-visible app; `settings` bridges a contributed Settings pane to
  an internal example view with `app: false`/`launcher: false`; `widget`
  is widget-only with no app/view; `extension` is an extension-only shell
  command plus `reference-notes` seam contribution with no app/view;
  `service` is server-only; `composite` combines the surfaces). Omitting
  `preset` returns the "What are you making?" question with the six
  choices and writes nothing until a preset is passed; shell-surface work
  stays core product). Remove old hard-coded
  `frame-menu` app anchors: the operating system generates the
  Applications menu from this registry and rescans feed it
  automatically, including the Dock (`_core/dock`, 0.109.0).

  Private modules' presentation (`shell.app`, `shell.launcher`,
  `visible`/`enabled` on already-declared `shell.commands[]`, plus
  non-destructive Add actions for a Settings pane, widget, menu & command,
  or background/server half) can be changed safely from Admin → Modules →
  **Presentation & Integration** or the admin presentation routes without
  overwriting source, other declarations, tools, widgets, settings panes,
  commands, or private module data. Adds create only new files from
  validated presets and append their declarations; flag edits change only
  booleans in `module.yaml` (validated candidate, atomic write, versioned
  commit, rescan). Existing files/declarations are refused, and adding a
  menu & command requires a module view. Shipped `_core` modules are
  product source: edit them through the gated `system_edit` path in Admin →
  System.

## The two halves

- **Server half** — runs in the backend process, in-process but
  behind a restricted loader: it can import only `ca:broker` and its
  own files. It registers tools and hooks through the broker, and
  gets a confined storage directory of its own. Core tools win name
  collisions; a module tool can never shadow a core tool.
- **Window half** — a store compiled to browser ESM on demand. It
  talks to the backend only through the brokered `ca:host` API:
  `api.get/post/stream`, `api.moduleFile`, `api.modules`, `navigate`,
  plus the host services below.

## Composition

A module contributes HTML fragments into named seams
(`ext/html/<seam>/*.html`, ordered by `data-order`). A fragment whose
root carries `data-panel-store="<file>.ts"` mounts that file as its
own store — that is how a widget fragment or Space contribution works.

The top bar is the standing example at shell scale (0.82.0): the
shell opens one seam (`shell-bar`), `_core/topbar`'s fragment fills
it, and the bar in turn hosts `bar_start`, `frame-menu`, and
`topbar-left` / `topbar-center` / `topbar-right` for other modules.
A seam's host is just a module whose fragment contains the slot.
The generated Applications menu is the standard app entry point;
`frame-menu` remains a legacy visual contribution seam, not a place
core apps should register themselves. Ship an app through `shell` in
its manifest instead.

## Hooks

Server halves may hook the turn loop (`prompt:start`, `prompt:end`,
`dispatch:pre`, `dispatch:post`). Every firing is noted in the trail.
A throwing hook fails isolated — the turn continues, flagged. Hooks
may shape prompt assembly and post-process results; they may never
touch gate decisions, trail integrity, or key custody. Those are
core-only, by design.

## The host surface (0.78.0)

What the host hands every store, beyond the brokered API:

- `host.markdown.render(text, variant?)` — the one markdown renderer
  (sentinel discipline: escape before the parser, restore after;
  unsafe link targets stripped, images dropped, tables wrapped).
  Returns an element to append; `'widget'` selects the widget-body
  CSS family. Modules do not carry their own renderer.
- `host.ui.toast(message, kind?)` — the toast voice (same as
  `host.toast`); `host.ui.confirm(message)` — a promise-based modal,
  true only on Confirm.
- `host.storage.get/set/remove(key)` — the module's own key-value
  state, persisted server-side under `module-data/<author>/<name>/kv/`
  through the KV routes (see Server API). Keys match
  `^[a-z0-9][a-z0-9._-]*$`, at most 128 chars; values are JSON up to
  64 KB serialized. A module can only address its own namespace. The
  Phase 4 storage door (`api.moduleStorage`) stays read-only — it
  reads the server half's files; `host.storage` is the window half's
  own state.
- `host.events.emit(name, detail?)` / `host.events.on(name, handler)` —
  coordination signals between modules over window events, with an
  unsubscribe handle. Cross-module names follow
  `<author>.<module>.<event>`; signals carry small details, never
  data or state.
- `host.shell` — OS shell services: `listApps()` (launcher-visible
  loaded apps), `openApp(id, { mode })` (stable module route; `mode:
  'focused'` default, or `'beside'` to open the shell-owned beside pane),
  `besideApp()` / `closeBeside()` (beside pane identity/close),
  `activeApp()` and `onActiveApp(handler)` (current app identity),
  `listCommands()` / `runCommand(id)` (typed command registry, disabled
  commands refuse; the same vocabulary menus, Dock search and Agent
  shell tools use),
  `listMenus()` / `listActiveMenus()` (owner-qualified menus and the
  active app's menus), `listStatus()` / `publishStatus(id, value)` /
  `onStatus(handler)` (typed status cluster), `listContexts()` /
  `publishContext(contextId, value)` / `clearContext(contextId)` /
  `onContexts(handler)` (declared concise context providers with
  provenance and permitted actions), `listSettings()` /
  `openSettings(ownerId, paneId)`, `mountSettingsPane(target, ownerId,
  paneId)` (mount a declared pane with its contributor's host API),
  `chrome()` (Menu Bar/Dock insets for collision-aware placement), and
  `spaceOpen()` / `setSpaceOpen(open)` / `onSpaceOpen(handler)` (bar
  ownership without DOM lookups). Menu Bar, Dock, and Settings use the
  same services; avoid duplicating routes, menus, or pane mounting.
- `module_scaffold` (a core tool, agent side) — asks "What are you
  making?" and stamps the chosen authoring preset (`application`,
  `settings`, `widget`, `extension`, `service`, `composite`) into
  `modules/brauk/<name>/`, manifest pre-validated with the loader's own
  validator, every file versioned, and loaded. Omitting `preset` returns
  the question with the six choices and writes nothing until the caller
  passes one. Refuses unknown presets, names that fail the module-name
  rule, and any module that already exists; `module-template/` remains the
  legacy application fallback.

## Changing a shipped module

Shipped `_core` modules are editable product source in L1
(`/l1/system/modules/_core/<name>/`), not forks copied into the
private layer. Never create a private `modules/_core` shadow: the
loader ignores that author namespace in L2. Edit the shipped module in
place with `system_status` and a gated `system_edit` changeset (or a
routed single-file L1 write). Each changeset validates manifest,
server halve, browser store and panel stores before committing once
and activating. `system_reset` restores one module to the accepted release. Product history is real git history; Admin → System
handles pending releases per module or whole-product and exports
a bundle for PR work. See **The System Layer** for the update and
recovery contract.

A private module at `modules/<author>/<name>/` remains the normal place
for a new user module (`module_scaffold`); it never shadows `_core`.
Module resolution is L2 private → L1 system product; L0 carries no
product modules, so `_core` is accepted from L1 only.
