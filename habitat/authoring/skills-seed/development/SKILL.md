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

- Your own modules live in the writable layer (`modules/<you>/<name>/`)
  and load without an image rebuild. To change a SHIPPED module, fork
  it whole with `module_fork` — never shadow its files one by one.
  A fork stops tracking the shipped version; its `.forked.json`
  records where it came from, and `L0/` paths are readable for diffs.
- Module code reaches the core only through the broker (`ca:broker`).
  No filesystem, no process, no network except what a tool declares.
- Writes to the layer are versioned automatically — every change you
  make is a commit in Time Travel's record.
- Verify by reading back: after creating or editing a module, check
  the module index and the compiled output before claiming it works.
