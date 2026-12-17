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
  are CSS variables (`--color-canvas`, `--color-surface-1`,
  `--color-accent-primary`, `--color-text-secondary`, status colors, …) and
  shared classes (`.card`, `.muted`, `.primary`, `.badge`, form controls)
  carry the house style. Don't restate token values; reference the variables.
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

## Styles

Your module's `style.css` loads **globally** when your view mounts (and is
removed when it unmounts). Prefix every selector with your module's root
class (`.starlog .entry { … }`) so modules can't collide. Global is a
trust: behave.
