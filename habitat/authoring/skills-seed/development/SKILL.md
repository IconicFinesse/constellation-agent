---
name: Development
description: Build and change Constellation Agent itself — modules, widgets, spaces, skills; routes to the authoring kit
---

Use this skill when the work is building or changing Constellation Agent
itself: a new module, a widget, a space, another skill, or a fix to one
that exists.

The authoring kit lives in `authoring/` in your home layer. Read its
router first — `authoring/development/SKILL.md` — then the chapter the
work belongs to:

- `authoring/development/server-half.md` — module server halves, tools,
  hooks, the broker.
- `authoring/development/window-half.md` — views, stores, panels, seams,
  the citizen contract.
- `authoring/development/widgets.md` — code widgets on the spaces canvas.
- `authoring/development/skills.md` — how skills (like this one) are
  written and placed.
- `authoring/development/module-template/` — the starting skeleton for
  a new module.

The rules that matter most:

- Your own new modules live in private L2 (`modules/<you>/<name>/`) and
  load without an image rebuild. `_core` is reserved for product source.
  To change a SHIPPED module, edit it in place through a gated
  `system_edit` changeset (or routed L1 `file_write`) — never copy it
  into the private layer. There is no `module_fork` or `.forked.json`.
  `system_status` reads state, `system_reset` restores one shipped
  module, and Admin → System reviews updates and exports product work.
  L0 is read-only factory recovery; L2 is private and never pushed.
- Module code reaches the core only through the broker (`ca:broker`).
  No filesystem, no process, no network except what a tool declares.
- Writes to the layer are versioned automatically — every change you
  make is a commit in Time Travel's record.
- Verify by reading back: after creating or editing a module, check
  the module index and the compiled output before claiming it works.
