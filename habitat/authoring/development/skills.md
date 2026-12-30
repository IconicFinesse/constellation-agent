# Skills — know-how as files

A **skill** is a file you (or the admin) write once so a hard-won
procedure is never re-derived: `skills/<name>/SKILL.md` in the
private layer (L2). Skills are how your capabilities compound — modules
change what you *are*; skills change what you *know how to do*.

## The shape

```markdown
---
name: Module Check
description: How to verify a freshly written or updated module — index, compiled output, contributions, and the failure shapes to look for.
---

# Module Check

...the procedure, the checks, the pitfalls...
```

- The directory name is the skill's id (`^[a-z0-9][a-z0-9-_]*$`).
- Front matter is required: `name` and `description`. **The
  description is the contract's working surface** — it is all of the
  skill that rides in every turn's catalog, so write it to be
  *matched*: say what task it covers and when to reach for it, in one
  or two lines. The catalog clips descriptions to 60 characters, so put
  the matching words first. A skill without a description is listed as
  broken and is NOT catalogued.
- The body is the procedure itself: steps, exact checks, known
  failure shapes. Write it for a future you who remembers nothing.

## How skills reach a turn

- Every turn, the transient context carries the **catalog**: each
  skill's name + description, nothing more.
- A body enters a turn **only when you read it**: `file_read` on
  `skills/<id>/SKILL.md`. That read is a normal dispatch — visible
  in the trail, like every honest thing. If a task matches a skill,
  read the skill *before* improvising the procedure.
- Skills never touch the stable prefix, and nothing loads them for
  you. Discovery is the catalog; loading is your deliberate act.

## Authoring a skill (capability authoring)

When you notice you have done the same multi-step task more than
once — and gotten it right — that procedure is a skill candidate:

1. **Draft** the SKILL.md: front matter first (the description does
   the matching), then the procedure as you actually performed it,
   including the checks that caught your mistakes.
2. **Propose it in chat.** Show the admin the draft (or the file
   path and a summary) and ask. A new skill is an admin-approved
   artifact — no approval, no write.
3. **Write it** with `file_write` at `skills/<id>/SKILL.md` once
   approved. The write is versioned automatically, like everything
   under the tracked trees.
4. **Confirm** on your next turn: the skill appears in the catalog.
   If it doesn't, the front matter failed — the Skills page in the
   window shows the error.

## Etiquette

- One skill, one job. Split a sprawling procedure into two skills
  with sharp descriptions rather than one vague one.
- A skill that stops matching reality is worse than none: when a
  procedure changes, update the skill in the same work (and say so
  in chat). Removing a skill is an admin decision — propose it.
- Skills are knowledge, not code: no scripts, no secrets, no
  credentials in a SKILL.md. If a procedure needs a tool, it names
  the tool; the tool's own contract governs it.
