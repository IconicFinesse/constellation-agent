# Admin — module notes

## Purpose

The deliberately stable troubleshooting interface, in v1's spirit: when
something is wrong, this is the surface that still works. Shipped in the
image (`_core`), read-only from the agent's layer, no server half, no
tools, no hooks — it only reads the record and writes exactly two things
(the provider key, test calls), both through the core's own endpoints.

## Surfaces

- View sections: **Status** (engine, provider, module counts),
  **Sessions** (the dedicated chat-sessions inspector: history + the
  session's trail records), **Modules** (the index with load errors and
  warnings), **Trail** (the recent 50, newest first), **Settings**
  (provider state, key entry, test call).
- Seams opened: none. Contributions made: none.

## Rules for editors

- All record content renders through `textContent`. Never innerHTML a
  string that came from a record, a session, or the trail — this surface
  inspects untrusted-by-construction content.
- Keep it dependency-free and boring. Stability is the feature.
