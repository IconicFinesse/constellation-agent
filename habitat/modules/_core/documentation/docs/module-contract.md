# The Module Contract

A module is a folder: `modules/<author>/<name>/`. Dropping the folder
in is installing it; the loader scans both roots and the writable
root shadows the shipped one **per file**.

## module.yaml

The manifest is thin. Everything is loose except `tools`, which is
strict — the gate must be able to classify a tool without running
module code.

- `title`, `icon`, `description` — presentation.
- `view` / `store` — the routed page and its TypeScript store.
- `surfaces` — where the module may mount (`main`, `overlay`).
- `server` — the server half's entry (optional).
- `tools` — declared tools: `name` (`^[a-z][a-z0-9_]*$`), `reach`
  (`storage` | `workspace` | `network` | `sandbox`), `gate`
  (`safe` | `gated`), optional `timeoutMs`.
- `tiles` — dashboard tile types offered to the homepage: `id`
  (`^[a-z][a-z0-9_-]*$`), `title`, optional `icon`, optional `spans`
  (⊆ {1, 2, 4}, default [1]). The fragment lives at
  `ext/tiles/<id>.html`; see *The Dashboard*.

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
own store — that is how dashboard panels work.

The top bar is the standing example at shell scale (0.82.0): the
shell opens one seam (`shell-bar`), `_core/topbar`'s fragment fills
it, and the bar in turn hosts `bar_start`, `frame-menu`, and
`topbar-left` / `topbar-center` / `topbar-right` for other modules.
A seam's host is just a module whose fragment contains the slot.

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
- `module_scaffold` (a core tool, agent side) — stamps the authoring
  kit's module template into `modules/brauk/<name>/`, manifest
  pre-validated with the loader's own validator, versioned, and
  loaded; refuses names that fail the module-name rule and any
  module that already exists.

## Changing a shipped module

Shipped `_core` modules are editable product source in L1
(`/l1/system/modules/_core/<name>/`), not forks copied into the
private layer. Never create a private `modules/_core` shadow: the
loader ignores that author namespace in L2. Edit the shipped module in
place with `system_status` and a gated `system_edit` changeset (or a
routed single-file L1 write). Each changeset validates manifest,
server halve, browser store and panel stores before committing once
and activating. `system_reset` restores one module to the accepted
factory release. Product history is real git history; Admin → System
handles pending image updates per module or whole-product and exports
a bundle for PR work. See **The System Layer** for the update and
recovery contract.

A private module at `modules/<author>/<name>/` remains the normal place
for a new user module (`module_scaffold`); it never shadows `_core`.
Module resolution is L2 private → L1 system product → L0 factory seed,
and `_core` is accepted only from the latter two.
