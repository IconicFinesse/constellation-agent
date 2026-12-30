# Memory

The agent's long-term memory is a set of plain files:
`memory/*.include.md` in the private layer. There is no database
and no hidden store — what the files say is what the agent knows.

## How memory reaches a turn

Every turn, the memory files' contents are assembled into the
turn's **transient context** under `[memory: <name>]` headers. The
stable prompt prefix is never touched by memory, so edits take
effect on the next turn without invalidating anything cached.

#### Entries and lines

Entries are addressed by their raw line number in their file. The
agent's memory tools write, correct, and delete by file + line,
which keeps edits byte-stable: a correction changes the line it
corrects and nothing else.

## The correction loop

When the user corrects the agent, the correction is written back
into the same entry that was wrong. Memory improves by replacement,
not accumulation — the file the Memory Atlas shows is the whole
story, and its git history (see [The Writable
Layer](docs/writable-layer.md)) shows every belief change.

## Sizing

The whole memory rides every turn, so it is kept deliberately
small — a handful of files, entries that earn their tokens. The
Atlas surfaces oversized entries so they can be condensed.

Memory is recall, not identity. Stable character lives in `identity/soul.md`
and Brauk's curated durable profile lives in `identity/user.md`; see
[Identity](docs/identity.md).

0.95.0: the injection is hard-capped at `memoryInjectMaxChars`
(default 12,000 chars; 0 disables). Past the cap, files are cut at
the file boundary and the turn's memory block says so:
`(memory truncated at N chars)`.
