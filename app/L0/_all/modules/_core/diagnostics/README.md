# Diagnostics

**Version 1.0.0** — a Constellation Agent page module (new in v1.6).

The engine already records a bounded, content-free log of every Tier 1 turn — timings, tool names, outcomes, token usage. Diagnostics is the window into that trail: what happened, what stalled, what was held, and which provider host answered — without SSH, without raw JSONL.

## The idea

When a chat freezes or an action goes missing, "what happened?" used to have no answer better than a guess. The turn log was designed to be that answer (started/finished record pairs, an orphan `started` as the signature of a wedged turn, usage counts that stay honestly `null` when a provider reports nothing) — but it could only be read over HTTP by hand. Diagnostics turns it into a surface three ways:

- **Turns** — every turn in the window, newest first: time, model, outcome badge, duration, iterations, tool calls, tokens. Click a turn for its step timeline: each model call (with the provider host and HTTP status, new in v1.6), each dispatch with its sizes and status, refusals, holds and their releases, and the watchdog's stall step when one fired.
- **Holds** — every destructive call the consent gate held, joined with its release: who released it (the user, or a cancellation), how long it waited, and the gated call's final status.
- **Service** — the basics at a glance: app version and build, log stats (records held, oldest record), and the configured model + endpoint host per agent surface. Hosts only — key material is never read or shown.

## Manners

- **Read-only.** The module reads through the existing authenticated `engine_log` API and the two agent config files. It writes nothing, anywhere.
- **Content-free in, content-free out.** The log carries counts, byte lengths, tool names and outcome words — never prompts, replies, arguments or results — and the page renders record text with `x-text` only.
- **Honest unknowns.** A provider that reported no usage shows "not reported", not zero. A turn with no finish record is badged stalled, loudly — that row is the one this page exists for.

## Install / remove

- Ships in v1.6 at `app/L0/_all/modules/_core/diagnostics/`; open it at `#/diagnostics`. It also appears on the dashboard Panels row automatically.
- Remove: delete the folder. The turn log itself is untouched either way.

## Files

- `view.html` — the page (Turns, Holds, Service tabs)
- `store.js` — data loading, filters, formatting (`diagnostics` store)
- `turns.js` — the pure record-merge logic (pairing, orphan detection, holds join, stats), shared with the node test suite
- `diagnostics.css` — module styles (`dg-` prefix)
- `ext/panels/diagnostics.yaml` — dashboard Panels manifest
- `AGENTS.md` — the module's contract for future editors
