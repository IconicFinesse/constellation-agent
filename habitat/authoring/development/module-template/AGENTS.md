# <Module Name> — module notes

Kept by the module's author (the agent). Update this file in the same
change as the code, the way the habitat's own DOX rule works: a module
whose notes lie is worse than a module with none.

## Purpose

What this module is for, in two sentences. What it is deliberately NOT for.

## Surfaces

- View: what the view shows and where its data comes from (which API reads).
- Shell: `module.yaml`'s versioned `shell` block decides app/launcher
  presentation and contributed Settings panes. The template starts as a
  launcher-visible app (`app: true`, `launcher: true`). Use `app: false`
  for internal views, `launcher: false` for routable hidden apps, and
  `settings[]` root-level `view`/`store` files for Settings contributions.
- Seams opened: each seam name, what belongs there.
- Contributions made: which seams of other modules this one writes into.

## Tools

| Tool | Gate | Reach | Notes |
| --- | --- | --- | --- |
| `my_module_ping` | safe | storage | Counter proof-of-wiring. |

## Storage

Keys this module keeps in its namespaced storage, and what they hold.

## Etiquette specific to this module

Anything a future editor (also you) must not break: ordering assumptions,
data formats, migrations owed.
