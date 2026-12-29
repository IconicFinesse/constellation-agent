# DOX — the house discipline

This habitat runs on **DOX**, the AGENTS.md discipline (after
[agent0ai/dox](https://github.com/agent0ai/dox), by the Agent Zero
team, MIT). DOX is not software — it is a documentation contract that
keeps an agent's work understandable and precise:

- **A hierarchy of AGENTS.md files.** Each layer has a root rail plus
  child files that own subtrees with local contracts. The closer a doc
  is to the work, the more specific it is; where docs conflict, the
  closer doc governs local details, and no child may weaken DOX.
- **Read before editing.** Walk from the layer rail to the target and
  read every AGENTS.md along the route. Re-read in the current session.
- **Update after editing.** Every meaningful change needs a DOX pass:
  update the closest owning AGENTS.md when purpose, scope, contracts, or
  structure change, refresh indexes, and remove stale text immediately.
  Docs record stable contracts, not diary entries.

## How it is wired here

- **L0's rail** is `L0/AGENTS.md`, read from the verified factory seed.
  Every shipped module carries its AGENTS.md in L1 product source.
- **The product rail** is `L1/root/AGENTS.md` inside the sparse product
  checkout. It travels with product commits and can itself be changed
  through a validated system changeset.
- **The private rail** is `L2/AGENTS.md`. It is seeded once when absent
  and belongs to the private layer; product releases never overwrite it.
- **The chain rides every turn.** The engine injects the product rail
  and the applicable private chain (space or bench AGENTS.md) into the
  transient `[dox]` section, bounded and recorded in the trail as
  `core/dox · dox-chain`. The agent walks other chains with file tools.
- **The authoring kit teaches it.** The development skill requires a
  module doc before editing and a DOX update in the same changeset.

DOX is a discipline, not a gate: nothing mechanical blocks an edit for
missing docs. The chain is in front of the agent, in its instructions,
and the trail shows what it was shown.
