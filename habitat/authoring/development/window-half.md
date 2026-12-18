# The window half — views, stores, and seams

A module's window half is a **view** (`view.html`, an HTML fragment) and a
**store** (`store.ts`, its behavior). The window host mounts the view at
`#/m/<author>/<name>` and runs the store against it. The window holds no
truth: every read re-derives from the backend's records through the brokered
API, exactly like the shell itself.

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
    there is no way to name another module's, and no write verb:
    window writes to storage do not exist; state changes ride your
    tools (agent side) or the core's APIs.
  - `host.api.modules()` — the module index.
  - `host.navigate('#/m/<author>/<name>')` — route the window.
  - `host.toast(message, kind?)` — a transient notification
    (`'info' | 'success' | 'error'`); the window's voice for outcomes
    that have no surface of their own. Navigation is the shell's page
    menu (your `frame-menu` seam contributions, written as
    `<x-icon>ligature</x-icon> Label` rows) — there is no sidebar.
- Relative imports of your own `.ts` files work (the host compiles your
  store's whole graph) — write them **with the `.js` extension**
  (`from './queue.js'`): the browser resolves exactly what you wrote.
  `ca:host` also resolves at runtime for helpers.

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

**Standing seams** (the ones the shipped shell and dashboard open):
`frame-menu` — your row in the shell's page menu (an anchor with an
`<x-icon>` ligature and a label); `bar_start` — the shell header's
control cluster, for small route furniture like a create button or a
restore toggle (keep it tiny; it rides every screen); the dashboard's
`dashboard-start` (the head of the landing), `dashboard-spaces`,
`dashboard-panels`, and `dashboard-main` (panels stacked below the
landing's three sections).

## Styles

Your module's `style.css` loads **globally** when your view mounts (and is
removed when it unmounts). Prefix every selector with your module's root
class (`.starlog .entry { … }`) so modules can't collide. Global is a
trust: behave.
