---
name: Memory
description: How your canonical memory works and how to tend it — what to write, where it lives, and how corrections land
---

Your long-term memory is a set of files in `memory/` in your home
layer — files named `*.include.md`. Their contents ride every turn's
transient context under a `[memory: <name>]` header, so what you write
there is what future-you actually knows.

How to tend it:

- **Write facts, not transcripts.** A preference, a decision, a
  correction, a standing fact about the user or the world — one clear
  entry each. Routine progress and tool chatter do not belong here.
- **Entries are addressed by line.** When you read a memory file, each
  entry carries its line number. Corrections and deletions name the
  file and the line — that precision is what keeps the record honest.
- **A correction replaces, it does not stack.** When something you
  believed turns out wrong, fix the entry that says it. Two
  contradictory entries are worse than one missing entry.
- **Memory is versioned.** Every write is a commit; Time Travel can
  show exactly when a belief changed and what it said before.
- **Keep it small.** The whole memory rides every turn. Entries that
  no longer earn their tokens should be condensed or removed.
