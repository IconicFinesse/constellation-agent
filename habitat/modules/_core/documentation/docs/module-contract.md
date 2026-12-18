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
  `api.get/post/stream`, `api.moduleFile`, `api.modules`, `navigate`.

## Composition

A module contributes HTML fragments into named seams
(`ext/html/<seam>/*.html`, ordered by `data-order`). A fragment whose
root carries `data-panel-store="<file>.ts"` mounts that file as its
own store — that is how dashboard panels work.

## Hooks

Server halves may hook the turn loop (`prompt:start`, `prompt:end`,
`dispatch:pre`, `dispatch:post`). Every firing is noted in the trail.
A throwing hook fails isolated — the turn continues, flagged. Hooks
may shape prompt assembly and post-process results; they may never
touch gate decisions, trail integrity, or key custody. Those are
core-only, by design.
