# _core/documentation — module notes

The documentation module (Phase 3 Step 7; Fidelity Step 8 grew the
library and the renderer). v1's module carried 20 documents about
the v1 system; porting them verbatim would document a system that
no longer runs, so 2.0's set is written fresh for this system — and
the *machinery* is the port: a docs tree inside the module, an
index, a reader.

- Docs live in `docs/` with `docs/index.json` as the table of
  contents (path, title, group, description). Add a document = add
  the file and one index line. The library stands at 20 documents in
  four groups (Start here / Building / How it works / Reference) —
  Dashboard rode the makeover (0.74.0), DOX rode its integration
  (0.76.0), Identity rode the identity layer (0.106.0), Dedicated
  Vision Routing rode 0.107.0, Constellation OS Item 1 (0.108.0)
  updated the Module Contract, The Window, and Authoring Modules for
  shell presentation, Applications, and Settings panes, and Item 6
  (0.113.0) added Migration and Troubleshooting, rewrote Authoring
  Modules around presets and Presentation & Integration, and
  refreshed the OS-surface docs and private-layer path references. The
  0.114.0 polish pass updated Authoring Modules, Module Contract, System
  Layer, Spaces and Widgets, Dashboard, The Window, and Migration and
  Troubleshooting for ask-first scaffold presets, non-destructive
  capability adds and badges, and keyboard accessibility keys.
- Rendering is the host's shared marked-backed renderer
  (`host.markdown.render`, the one renderer since 0.78.0 — the
  per-module markdown.ts copies are retired) with the sentinel
  discipline: escape before the parser, restore after — document
  text can never become live markup, but full markdown renders
  (links, tables, blockquotes, h4–h6). Links to sibling docs (`docs/<name>.md`)
  open in the reader; other links keep the renderer's safety rules.
- Keeping these docs TRUE is part of changing the system: when a
  contract changes, its document changes in the same commit. (Step 8
  caught its own example: the test-call route is `/api/test/call`,
  not a provider-namespaced path — verified against the router.)
- OS-fit (0.116.0): `shell.commands` declares `open` (route to the
  library); `shell.menus` attaches a `Documentation` menu while the app
  is active; `store.ts` publishes the `documentation` context provider
  with the current document title/group and library size, cleared on
  unmount. The reader's open document drives the summary.
- Visual polish (0.118.0): the reader now marks the open document in
  the tree (`.docs-link.is-active` + `aria-current="page"`), the frame is
  capped at 1120px with a 78ch prose measure, the grid uses
  `minmax(0, 1fr)` columns, and links/body padding tighten at narrow widths.
- Promotion slice (0.122.0): System Layer and Writable Layer updated for the local product commit
  log, **Locally modified** badges, export bundle seeded ref, and the host
  `habitat/drills/promote-product-export.sh` handoff.
- Constellation OS guide (0.121.0): added `docs/constellation-os.md` as
  the front door for the OS layer — surfaces, `shell` contract,
  `host.shell`, worked example and code map; indexed under Building and
  linked from Overview, Authoring Modules, Module Contract, the authoring
  kit (`SKILL.md`, `window-half.md`), the `skills-seed/development`
  router, and L1 root AGENTS.
