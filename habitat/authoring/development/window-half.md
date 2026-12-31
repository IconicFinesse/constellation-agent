# The window half — views, stores, and seams

A module's window half is a **view** (`view.html`, an HTML fragment) and a
**store** (`store.ts`, its behavior). The window host mounts the view at
`#/m/<author>/<name>` and runs the store against it. The window holds no
truth: every read re-derives from the backend's records through the brokered
API, exactly like the shell itself.

For the Constellation OS map — surfaces, the full `shell` contract,
`host.shell`, and the `composite` worked example — read
`L1/modules/_core/documentation/docs/constellation-os.md`.

## The view

Plain HTML, no wrapper — the fragment IS the surface:

```html
<section class="card starlog">
  <h2>Star Log</h2>
  <p id="log-empty" class="muted">Nothing logged yet.</p>
  <ul id="log-list"></ul>
  <x-extension seam="starlog-footer"></x-extension>
</section>
```

- Use the **visual kit**: the shell's stylesheet is already loaded. Tokens
  are CSS variables — the canonical family is `--color-*` (`--color-canvas`,
  `--color-surface-1/2/3`, `--color-surface-glass`, `--color-border-soft/
  strong`, `--color-text-primary/secondary/tertiary`, `--color-accent-
  primary/-strong`, `--color-ice`, `--color-hold`, the `--color-status-*`
  colors, plus `--space-card-*` and `--exec-*`) — and shared classes
  (`.card`, `.panel-card`, `.panel-line`, `.muted`,
  `.dashboard-section-title`, `.primary-button`, `.secondary-button`,
  `.confirm-button`, `.badge`, form controls) carry the house style.
  Don't restate token values; reference the variables. **Only reference
  tokens and classes that exist in the kit or your own stylesheet** — the
  build's kit test fails on a reference that resolves nowhere (a whole
  family of invented names once rendered half the app transparent). Icons
  are v1's self-hosted Material Symbols: write `<x-icon>home</x-icon>` with
  a ligature name, never an emoji glyph.
- Declare the seams you open in `module.yaml` (`seams:`), and place an
  `<x-extension seam="name">` element where contributions belong.

## The store

```ts
import type { ModuleHostApi, ModuleStore } from 'ca:host';

export function createStore(host: ModuleHostApi): ModuleStore {
  return {
    async mount(el) {
      const data = await host.api.get('/api/example');
      // render from the record into el — the view is a projection
    },
    unmount() { /* release listeners/timers you created */ },
  };
}
```

- `createStore(host)` is the entry; `mount(el)` receives your view's root
  stage element. Everything you render derives from what the API returned —
  when in doubt, re-read the record rather than trusting local state.
- The brokered API is your only door:
  - `host.api.get(path)` / `host.api.post(path, body)` — the backend's API,
    authenticated as the admin's session.
  - `host.api.download(path, filename)` — fetch a path as a file
    download (the response body lands in the browser as `filename`).
  - `host.api.moduleFile(rel)` — read one of your own module's files.
  - `host.api.moduleStorage(rel?)` — your own server-half **storage**,
    read-only: no argument lists it, a file path reads it (text only;
    binary comes back flagged, never as bytes). This is how a view
    shows state your tools maintain. It is confined to YOUR storage —
    there is no way to name another module's, and no write verb: this
    door reads what your tools maintain; the window half's own
    key-value persistence is `host.storage` (below).
  - `host.api.modules()` — the module index.
  - `host.navigate('#/m/<author>/<name>')` — route the window. Module
    routes are stable deep links; the generated Applications menu is the
    standard entry point (declare `shell` in your manifest, not an old
    `frame-menu` anchor).
  - `host.toast(message, kind?)` — a transient notification
    (`'info' | 'success' | 'error'`); the window's voice for outcomes
    that have no surface of their own. There is no sidebar.
  - `host.markdown.render(text, variant?)` — THE markdown renderer:
    sentinel-discipline, returns an element you `appendChild` (never
    assign rendered HTML yourself). Default variant `'message'`; pass
    `'widget'` for YAML-widget-body styling. Do not copy a renderer
    into your module — this is the one.
  - `host.ui.confirm(message)` — a promise-based modal: resolves
    `true` only when the user picks Confirm. Use it before
    destructive actions in your surface.
  - `host.storage.get(key)` / `.set(key, value)` / `.remove(key)` —
    your module's own key-value state, persisted server-side under
    your module-data. Keys are `^[a-z0-9][a-z0-9._-]*$` (≤128 chars);
    values are JSON up to 64 KB serialized. `get` resolves `null`
    for a missing key.
  - `host.events.emit(name, detail?)` / `host.events.on(name, handler)` —
    coordination signals between modules; `on` returns the
    unsubscribe function (call it in `unmount`). Name cross-module
    events `<author>.<module>.<event>`. Signals carry small details —
    never data or state; re-read the record instead.
  - `host.shell` — the OS shell service: `listApps()` / `openApp(id)` /
    `activeApp()` / `onActiveApp(handler)` for applications,
    `listCommands()` / `runCommand(id)` for typed commands (disabled
    commands refuse), `listMenus()` / `listActiveMenus()` for the Menu Bar,
    `listStatus()` / `publishStatus(id, value)` / `onStatus(handler)` for
    the typed status cluster, `listSettings()` / `openSettings(ownerId,
    paneId)` / `mountSettingsPane(target, ownerId, paneId)` for Settings,
    `chrome()` for Menu Bar/Dock insets, and `spaceOpen()` /
    `setSpaceOpen(open)` / `onSpaceOpen(handler)` for bar ownership.
    The host uses it for Settings; modules normally only need
    `host.shell` when they present navigation, menus, status, or chrome.
- Relative imports of your own `.ts` files work (the host compiles your
  store's whole graph) — write them **with the `.js` extension**
  (`from './queue.js'`): the browser resolves exactly what you wrote.
  `ca:host` also resolves at runtime for helpers.

## Applications and Settings panes

A manifest `shell` block turns a module’s routed view into an application
without changing its view/store pair. The backend validates it and returns
`shell` metadata on `/api/modules`; the top bar's generated **Applications**
menu lists only loaded `application && launcher` modules and re-reads the
registry whenever opened, so rescanning a new app makes it appear without
editing a menu fragment.

```yaml
shell:
  version: 1
  app: true
  launcher: true
  settings:
    - id: preferences
      title: Preferences
      icon: "tune"
      description: What this pane configures
      category: Modules
      order: 50
      keywords: ["preferences"]
      view: settings-pane.html
      store: settings-pane.ts
```

Settings owns the navigation, category grouping, search, page header, and
failure display. A pane mount is a second view/store pair that receives the
**contributing module’s** host API (storage, brokered API, events) — not
Settings’ API. Write pane selectors with your own prefix, keep cleanup in
`unmount()`, and use `host.storage` for its own saved state. A broken pane
is isolated: its section shows an error while Settings and other panes keep
working. Panes are declared, not discovered by scanning arbitrary files;
unknown fields, bad ids, unsafe paths, and missing view/store files fail
module validation. See `_core/reference` for the complete working app +
pane example.

Commands, menus, and status use the same manifest: `commands` declare typed
actions (`route` must be a `#/…` hash route, `system` is allowlisted to
`about`/`sign-out`, `event` must be namespaced); `menus` reference local
command ids for the owning app's Menu Bar menu; `status` declares entries
whose live value comes from `host.shell.publishStatus(id, {text, tone,
visible})` and whose click follows the declared command. The Dock
(`_core/dock`, 0.109.0) is a menu-bar-style module fragment (`dock-bar`
seam) with automatic applications, `host.storage` preferences at version 1
(pins/order; unknown versions are shown as defaults without overwriting),
active-app switching, and search across apps, Settings pages, and visible
commands. Everything rides the typed `host.shell` contract — no module
reaches into the Menu Bar's DOM.

On the same contract, an app can declare `shell.context` and publish a
concise summary for the Agent's context strip with
`host.shell.publishContext(id, { summary, actions? })` (declared command
ids only); the host adds provenance and the summary disappears on
`clearContext(id)` or unmount. `host.shell.openApp(id, { mode: 'focused'
| 'beside' })` opens an app normally or in the shell-owned beside pane;
`besideApp()`/`closeBeside()` track it. These are the same registry calls
used by Menu Bar, Dock search, and Agent shell tools.

## Seams — composing with other modules

To contribute into another module's seam, place fragments in YOUR module:

```
ext/html/<seam-name>/<file>.html
```

The host collects contributions from **all** modules for a seam and inserts
them sorted by the fragment root element's `data-order` (ascending; absent
means 0). Fragments may themselves contain `<x-extension>` slots.

```html
<div class="starlog-badge" data-order="10">✦ kept by the star log</div>
```

Contribution etiquette: a contribution is a guest in someone else's
surface. Keep it small, self-contained, and removable — if your module is
deleted, the seam should close cleanly without you.

**A fragment that needs behavior** carries `data-panel-store="<file>.ts"`
on its root element: the host compiles that file as the fragment's own
store entry and mounts it against the fragment root with your module's
brokered API (the approvals panel and this kit's reference module both
work this way). A fragment without the attribute is static HTML.

**Desktop widgets (0.110.0)** use the same `data-panel-store` rule, but
declare themselves in `module.yaml` under `widgets:` (id, title,
description, icon, spans, `multiple`, `companion`, optional `config`
fields) and keep the fragment at `ext/widgets/<id>.html`. The host passes
`host.widget = { kind, instanceId, config, ownerApp }` to the panel store,
so two differently configured placements of one widget render and persist
independently while still receiving only the owner's brokered API. A
broken widget becomes a named failure surface; it never breaks its
siblings. See `_core/documentation/docs/dashboard.md`.

**Standing seams** (the ones the shipped modules open): the top bar
is a module (`_core/topbar`) and hosts the bar's seams — `frame-menu`
— a legacy visual fragment slot (the generated **Applications** menu
now lists declared apps from the manifest registry, so do not add a
duplicate app anchor here); `bar_start` — the bar's left control cluster,
for small route furniture like a create button or a restore toggle
(keep it tiny; it rides every screen); `topbar-left`,
`topbar-center`, and `topbar-right` — the bar's general slots, left
cluster, center, and the right status cluster, for any small
contribution of your own; and the shell's `dock-bar` seam, filled by
the core Dock module (`_core/dock`, 0.109.0) — a persistent launcher /
search surface, not a floating-window system. The dashboard's
`dashboard-start` (the head of the landing), `dashboard-spaces`,
`dashboard-panels`, and `dashboard-main` (panels stacked below the
landing's three sections).

## Styles

Your module's `style.css` loads **globally** when your view mounts (and is
removed when it unmounts). Prefix every selector with your module's root
class (`.starlog .entry { … }`) so modules can't collide. Global is a
trust: behave.
