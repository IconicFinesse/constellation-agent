# Skills

Skills are know-how as files: `skills/<name>/SKILL.md` in the
writable layer, in the same format family as v1 — front matter
(`name`, `description`) over a markdown body that carries a
procedure.

## The catalog discipline

- The engine reads **front matter only** to build the catalog.
  Every turn's transient context carries the catalog — each skill's
  name and one-line description (clipped to 60 chars, 0.95.0) —
  noted in the trail like every other injection.
- A skill's **body is never injected**. It enters a turn only when
  the agent deliberately reads the file with `file_read`, an
  ordinary dispatch in the trail. Nothing auto-loads, and skills
  never mutate the stable prefix (the F4 rule).
- A skill whose front matter lacks a description is listed in the
  index **with its error** — visible on the Skills page, excluded
  from the catalog, never fatal.

## Capability authoring

A repeated task becomes a skill through a flow, not a switch:

1. The agent notices a procedure it has performed more than once
   and drafts a SKILL.md.
2. It proposes the draft in chat; the admin's approval is the
   consent.
3. The write is an ordinary, versioned `file_write` into `skills/`
   — skills live under the tracked trees, so a skill's birth and
   every later edit are Time Travel history.
4. The next turn's catalog proves it landed.

## Boundaries

- Skills are knowledge, not code: no scripts and no secrets live in
  a SKILL.md.
- The authoring kit (seeded at `authoring/`) is the manual, not a
  skill — it is host-maintained and version-stamped, while `skills/`
  is the living tree the agent and admin grow together.
