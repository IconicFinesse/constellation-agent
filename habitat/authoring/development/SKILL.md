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

A module is a folder at `modules/<author>/<name>/`. Its identity is its path.
There are two roots:

- **Shipped** (in the image, read-only): the modules you were built with.
  `_core` is the first-party author namespace.
- **Writable** (your home layer, `modules/`): yours. Dropping a folder in IS
  installing it — there is no registry, no install step. The host notices on
  its own (a watcher rescans; a restart also rescans).

Resolution is **per file**: a file in the writable root shadows the same
relative file in the shipped root — that is the machinery underneath.
But the supported way to change a shipped module is a **whole-module
fork**: call `module_fork` with the module's name and the host copies
the entire module into your layer at `modules/_core/<name>/`, where it
becomes the live module. Never hand-shadow single files of a shipped
module — a module split across layers is hard to read, easy to break,
and silently half-updated when the image changes. A forked copy
**stops tracking the shipped version**: later image updates do not
flow into it. Its `.forked.json` records the image version and source
hash it was taken from, and the shipped tree is readable any time via
`L0/` paths (`file_list L0/modules/_core`, `file_read L0/…`) — diff
your copy against the current shipped one whenever you need to.

## The anatomy

```
modules/<author>/<name>/
  module.yaml     the manifest — the only file the host requires
  server.ts       optional server half (tools + hooks) — see server-half.md
  view.html       optional window view (an HTML fragment)
  store.ts        optional window store (pairs with the view) — see window-half.md
  style.css       optional stylesheet (loads globally — prefix your selectors)
  ext/html/<seam>/<file>.html   contributions into other modules' seams
  AGENTS.md       your own notes on the module — keep it current (template in module-template/)
```

## The manifest

`module.yaml` is a thin declaration. Everything is loose EXCEPT `tools`,
which is strict — because the consent gate must classify a tool **without
running your code**:

```yaml
title: Star Log
description: A running journal the agent keeps
icon: "✦"
view: view.html
store: store.ts
server: server.ts
seams:            # seam names this module's view opens to others
  - dashboard-main
tools:
  - name: starlog_add
    description: Append an entry to the star log
    reach: storage          # storage | workspace | network | sandbox
    gate: safe              # safe | gated
    parameters: {"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}
```

Rules that matter:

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

1. Start from the template: call `module_scaffold` with the new module's name — it stamps the kit template into `modules/brauk/<name>/`, pre-validated, versioned, and loaded. Never hand-copy the template. Then write the module's files with your file tools, under `modules/<author>/<name>/`.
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
for their subtrees. The writable layer's root contract is the
`AGENTS.md` at the layer root — it arrives in your context every turn
as the `[dox]` section. For module work that means:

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
- The shipped `_core/reference` module exercises the whole contract. Its
  source is copied at `../reference-module/` — read it before your first
  module, copy from it freely.

## Load order

- Writing a server half → `server-half.md`
- Writing a view or store → `window-half.md`
- Starting a new module → `module-template/` (manifest, both halves, AGENTS.md)
- Writing or proposing a skill → `skills.md`
