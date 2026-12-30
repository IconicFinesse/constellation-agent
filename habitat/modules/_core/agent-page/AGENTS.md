# About Constellation Agent — module notes

## Purpose & ownership (0.118.0 decision)

This module is the static "About Constellation Agent" reference page, owned by
Settings → Agent as a contributed pane (`_core/agent-page:about`). It is **not**
an app route anymore: `shell.app: false`, `shell.launcher: false`, no surfaces.
The Agent chat footer's info button opens the Settings pane via
`host.shell.openSettings('_core/agent-page', 'about')`. The Launchpad "Agent"
chip, Spaces' "Ask the agent" example, and Admin's admin-agent shortcut all go
to `_core/agent` (the chat/citizen), not here.

In v1 the module named `agent` WAS this character page; in 2.0 `_core/agent` is
the chat/citizen, so this content is a companion to Settings identity rather
than a second agent surface.

## The identity mapping (deliberate, recorded)

v1's second card edited a personality prompt-include file. 2.0 splits that job
honestly: identity is in the profile/identity documents (Settings → Agent soul,
About Brauk), memory is in the canonical memory files (Memory Atlas). The pane
links to those surfaces directly and does not fake an editor for a file that no
longer exists. The copy's runtime claims are 2.0's truth (container habitat,
versioned self-modification), not v1's browser-runtime text.

## Contracts

- Static view-only Settings pane: no store, no server, no tools, no commands.
- Content and CSS stay in this module (`view.html` + `style.css`); the Settings
  host mounts it with this owner's brokered API and global CSS.
- Artwork rides the window's statics (`/static/astronaut_no_bg.webp`); the
  float animation is disabled under `prefers-reduced-motion`.
- Action links style as bordered buttons with `:focus-visible` outlines and
  wrap at narrow pane widths; the grid collapses to one column at ≤760px.

## Visual polish (0.118.0)

Hero avatar/copy share one row (smaller 112px avatar, 88px at ≤480px), card
backgrounds use the stronger `rgba(7, 17, 31, 0.55)` surface, actions are
uniform bordered buttons with icons, and the "Where to edit" facts row makes
the three edit doors scannable without duplicating their editors.
