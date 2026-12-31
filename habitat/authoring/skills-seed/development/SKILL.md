---
name: Development
description: Build and change Constellation Agent itself — modules, widgets, spaces, skills; routes to the authoring kit
---

Use this skill when the work is building or changing Constellation Agent
itself: a new module, a widget, a space, another skill, or a fix to one
that exists.

The authoring kit lives in L1 product source at
`L1/authoring/development/`. Read its router first —
`L1/authoring/development/SKILL.md` — then the chapter the work belongs
to:

- `L1/authoring/development/server-half.md` — module server halves, tools,
  hooks, the broker.
- `L1/authoring/development/window-half.md` — views, stores, panels, seams,
  the citizen contract.
- `L1/authoring/development/widgets.md` — code widgets on the spaces canvas.
- `L1/authoring/development/skills.md` — how skills (like this one) are
  written and placed.
- `L1/authoring/development/module-template/` — the starting skeleton for
  a new module.
- `L1/modules/_core/documentation/docs/constellation-os.md` — Constellation
  OS: the OS layer and `shell` contract, and how modules plug into Menu
  Bar, Dock, Desktop, Spaces, Settings, and Agent.

**Making a module part of Constellation OS:** declare `shell:` in
`module.yaml` (`app`, `launcher`, `settings[]`, `commands[]`, `menus[]`,
`status[]`, `context[]`) and `widgets:` for Desktop/Space cards; publish
live OS state with `host.shell` (`publishStatus`, `publishContext`, etc.).
`module_scaffold` with `preset: "composite"` is the complete worked
example; the shipped `_core/reference` module is the product example.
Never reach into the Menu Bar, Dock, or Settings DOM. Shell-surface
changes themselves are L1 `_core` product work.

The rules that matter most:

- Your own new modules live in private L2 (`modules/<you>/<name>/`) and
  load without an image rebuild. `_core` is reserved for product source.
  To change a SHIPPED module, edit it in place through a gated
  `system_edit` changeset (or routed L1 `file_write`) — never copy it
  into the private layer. There is no `module_fork` or `.forked.json`.
  `system_status` reads state, `system_reset` restores one shipped
  module, and Admin → System reviews updates and exports product work.
  L0 is the read-only CA runtime; L2 is private and never pushed.
- Module code reaches the core only through the broker (`ca:broker`).
  No filesystem, no process, no network except what a tool declares.
- Writes to the layer are versioned automatically — every change you
  make is a commit in Time Travel's record.
- Verify by reading back: after creating or editing a module, check
  the module index and the compiled output before claiming it works.
