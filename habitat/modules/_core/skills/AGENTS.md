# _core/skills — module notes

The skills page (Phase 4 Step 4; Fidelity Step 8: parsed rendering
+ placement in the data + the seeded library).

- The catalog the page shows is the same catalog the engine injects
  into each turn's transient context (names + descriptions) —
  catalog-first, body on demand, the stable prefix never touched.
  Every index entry carries `placement: 'transient'` in the data
  itself; the page shows it as a chip, the way v1's front matter
  stated placement as part of a skill's contract.
- The body reader parses the front matter into a header and renders
  the markdown body through the host's shared sentinel renderer
  (`host.markdown.render`, the one renderer since 0.78.0): structure
  renders, raw HTML still never becomes live markup. (This replaced
  the Phase 4 raw `<pre>`; the safety property is unchanged, the
  mechanism is the framework's.)
- A skill listed with ⚠ has a front-matter problem; it is shown
  (never silently dropped) but NOT catalogued to the agent.
- This module is a viewer. Skills are authored by the agent in chat
  with the admin's approval (Phase 4 Step 5's flow) and land as
  files under L2 `skills/` — versioned like everything else there.
  The shipped library seeds from the authoring kit's `skills-seed/`
  on kit refresh, additively — existing skills are never overwritten
  (Step 8: development, memory, pdf-report).
- OS-fit (0.116.0): `shell.commands` declares `open` and `refresh`
  (event `skills.refresh`); the store reloads the catalog on the event,
  marks the selected item (`aria-pressed`, `.selected`) and publishes
  the `skills` context summary with the selected skill or catalog size.
  The list scrolls independently and the layout stacks at ≤820px.
