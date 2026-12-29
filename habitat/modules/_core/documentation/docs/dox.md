# DOX — the house discipline

This habitat runs on **DOX**, the AGENTS.md discipline (after
[agent0ai/dox](https://github.com/agent0ai/dox), by the Agent Zero
team, MIT). DOX is not software — it is a documentation contract that
keeps an agent's work understandable and precise:

- **A hierarchy of AGENTS.md files.** The root of each layer is its
  rail — project-wide instructions plus an index of its children.
  Child AGENTS.md files own subtrees with local contracts. The closer
  a doc is to the work, the more specific it is; where docs conflict,
  the closer doc governs local details, and no child doc may weaken
  DOX itself.
- **Read before editing.** Before touching a tree, walk from its
  layer root to the target and read every AGENTS.md along the route.
  The nearest doc is the local contract. Re-read in the current
  session — do not rely on memory.
- **Update after editing.** Every meaningful change requires a DOX
  pass before the work is done: update the closest owning AGENTS.md
  when purpose, scope, contracts, or structure change; refresh any
  index that names what changed; remove stale or contradictory text
  immediately. Docs record stable contracts, not diary entries.

## How it is wired here

- **L0's rail** ships in the image at `L0/AGENTS.md`; every shipped
  module carries its own AGENTS.md beside its manifest.
- **L1's rail** lives at the layer root (`L1/AGENTS.md`). The server
  seeds it once when a layer has none and never overwrites it — from
  then on it belongs to the layer's owner, like the dashboard layout.
- **The chain rides every turn.** The engine assembles the applicable
  chain — the L1 rail, plus a space's or bench's own AGENTS.md when
  the turn is situated in one — into the `[dox]` section of the
  turn's transient context, bounded and noted in the trail as
  `core/dox · dox-chain`. The agent still walks chains itself, with
  its file tools, for trees a turn is not situated in.
- **The authoring kit teaches it.** The development skill carries the
  module-level form of the contract: read a module's doc before
  editing it, carry one in every module you author, update it in the
  same change as the code.

DOX here is a discipline, not a mechanism: nothing gates an edit on
it. The chain is in front of the agent, the contract is in its
instructions, and the trail shows what it was shown.
