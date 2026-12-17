# _core/skills — module notes

The skills page (Phase 4 Step 4). It renders the core's skills index
(`GET /api/skills` — front matter only) and reads one skill's full
text (`GET /api/skills/:id`) into a text-only `<pre>`: skill content
is agent-facing prose and never becomes live markup here.

- The catalog the page shows is the same catalog the engine injects
  into each turn's transient context (names + descriptions). A skill
  listed with ⚠ has a front-matter problem; it is shown (never
  silently dropped) but NOT catalogued to the agent.
- This module is a viewer. Skills are authored by the agent in chat
  with the admin's approval (Phase 4 Step 5's flow) and land as
  files under L2 `skills/` — versioned like everything else there.
