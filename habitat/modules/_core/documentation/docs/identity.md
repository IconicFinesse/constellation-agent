# Identity

CA has two curated identity documents in private L2:

```text
L2/identity/soul.md
L2/identity/user.md
```

They answer two different questions and enter a turn at two different points.

| Document | Question | Where it enters |
| --- | --- | --- |
| `soul.md` | Who is CA? | The stable system prefix, after the fixed program identity |
| `user.md` | Who is Brauk? | Its own transient system block, immediately before memory |

## How they reach a turn

Both files are read once at turn start and held constant for every model call in that turn. An edit applies from the next turn, never midway through a turn.

- **Soul** joins `IDENTITY_V1` in the stable system prefix. The program identity still comes first; the soul adds character, judgment, and relationship, not a way to remove the tool-record or layer invariants. Editing the soul changes the prefix digest on the next turn.
- **User** joins transient context under `[user: identity/user.md]`, wrapped as durable reference information rather than a command. Editing it does not change the stable prefix digest.
- Transient order is module prompt hooks, **user**, memory, skills, DOX, spaces, home sketch, bench priming, date, attachments.

Blank or absent files add no block and leave the prompt as it was before identity files existed. Each file is capped at **16,000 characters**. A write above the cap is refused without changing the stored bytes. If a file is edited outside CA to a larger size, the prompt projection is cut visually with `[identity truncated at 16,000 characters]`; the stored file is never silently rewritten, and Settings still reads the full file so it can be repaired.

A failed read is isolated to that file. The turn continues with the fixed identity and any other available document, and the trail records a content-free `core/identity` error step. Successful injection is trail-noted with filename and approximate tokens only — identity prose is never copied into the trail. Prompt inspection shows the exact assembled text: soul inside `Stable prefix (system)`, user as `user: identity/user.md`.

## Editing and history

Settings → **Agent soul** and **About Brauk** edit the two files directly. The ordinary Files page and L2 file tools can edit them too.

`identity/` is a tracked private tree. Every write becomes a private git commit, appears in file history, and participates in private Time Travel/revert. It never enters product source or any public remote.

Product starter templates live in `L1/starter/identity/`. They seed only when the matching private file is absent; they never overwrite a lived-in identity, including an intentionally empty file.

## Identity is not memory

- **Soul** is stable character. It is not a diary.
- **User** is Brauk's durable, curated profile. It is not project state or a pile of learned facts.
- **Memory** is what CA learned, corrected by replacement in `memory/*.include.md`.

There is no automatic synchronization from `profile.json`, memory, Honcho, or another agent. `profile.json` remains the account/display record in the window. Identity is deliberately curated so it stays small and meaningful, and it is never mixed with recall or subject to memory-file truncation.
