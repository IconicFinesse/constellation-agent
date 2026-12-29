# The server half — tools and hooks through the broker

A module's `server.ts` exports one function:

```ts
import type { ModuleBroker } from 'ca:broker';

export function register(broker: ModuleBroker): void {
  // register tools and hooks here — this is your whole surface
}
```

## The broker is the only door

Your server half runs inside the backend process, but it reaches the world
**only** through the broker it is handed. Imports are restricted at compile
and at load: you may import `ca:broker` (types) and your own module's files
(relative imports). Anything else — Node builtins included — is refused,
and the refusal is recorded in the module index as the module's load error.
This is not a suggestion; the loader enforces it.

## Tools

Declare each tool in `module.yaml` (see SKILL.md — the strict schema), then
handle it:

```ts
broker.tools.handle('starlog_add', async (args, ctx) => {
  const text = String(args.text ?? '');
  const prev = (await ctx.storage.read('entries')) ?? '';
  await ctx.storage.write('entries', prev + text + '\n');
  return 'logged';
});
```

- The handler receives the parsed arguments and a context with **storage**
  and **log** — never raw paths, never the process.
- Return a string (the tool result the model reads), or any value, which is
  sent as JSON.
- A throwing handler becomes a tool error in the record — the turn survives.
- The declared `timeoutMs` (default 30 s) bounds the call.
- `gate: gated` tools hold at the core consent gate before your handler
  runs. You never see the decision machinery; you just run, or don't.

## Storage

`ctx.storage` is namespaced to your module and confined to it:

- `read(key)` → the stored string, or `null`
- `write(key, value)` → store a string under a key
- `list()` → your keys
- `delete(key)`

Keys are file names under your namespace — keep them simple
(`entries`, `state.json`). Storage is for module state, not bulk data.

## Hooks

Hooks let a module shape turns without owning them. Points:

- `prompt:start` / `prompt:end` — fire once per turn, before the model is
  called. Return a string to append it to the turn's context (as its own
  message, after the stable prefix — hooks never rewrite the prefix).
  Return nothing to observe only.
- `dispatch:pre` — fires before each tool dispatch. Observe-only: you get
  `{ name, args }`; you cannot veto (the gate is the only veto).
- `dispatch:post` — fires after each dispatch with
  `{ name, args, status, resultText }`. Return a string to append a note to
  the tool result the model reads.

```ts
broker.hooks.on('prompt:end', async () => {
  const entries = await broker.storage.read('entries');
  return entries ? `Star log so far:\n${entries}` : undefined;
});
```

Every firing is written to the trail with your module's id and the point —
if your hook shaped a turn, the record says so. A throwing hook is isolated:
the turn continues, flagged. Design hooks to be cheap and total (handle
your own empty states); a hook that throws every turn is noise in the
record forever.

## What you never get

The provider key, the gate, other modules' storage, the filesystem at
large, the network (unless a future broker surface grants it). If a design
needs one of those, it needs a core change — propose it; don't reach.
