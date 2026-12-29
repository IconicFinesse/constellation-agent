# Agent Page — module notes

## Purpose

v1's `#/agent` character page, ported (Fidelity Pass Step 3): the agent
presented as a character — floating astronaut, what-CA-is copy, repo
link. In v1 the module named `agent` WAS this page; in 2.0 `_core/agent`
is the chat/citizen, so the page lives under its own id.

## The personality mapping (deliberate, recorded)

v1's second card edited a personality prompt-include file. 2.0 splits
that job honestly: identity in the profile record (Settings), memory in
the canonical memory files (Memory Atlas). The page's second card says
so and links to both — it does not fake an editor for a file that no
longer exists. The copy's runtime claims are 2.0's truth (container
habitat, versioned self-modification), not v1's browser-runtime text.

## Contracts

- View-only module: no store, no server, no tools.
- Artwork rides the window's statics (`/static/astronaut_no_bg.webp`).
