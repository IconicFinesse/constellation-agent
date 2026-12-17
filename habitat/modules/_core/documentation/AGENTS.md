# _core/documentation — module notes

The documentation module (Phase 3 Step 7). v1's module carried 20
documents about the v1 system; porting them verbatim would document
a system that no longer runs, so 2.0's set is written fresh for this
system — seven documents (overview, module contract, authoring,
spaces and widgets, skills, engine and trail, safety model) — and
the *machinery*
is the port: a docs tree inside the module, an index, a reader.

- Docs live in `docs/` with `docs/index.json` as the table of
  contents (path, title, group). Add a document = add the file and
  one index line.
- Rendering is escape-first markdown (headings, lists, code, inline
  code/bold/em) — document text can never become live markup.
- Keeping these docs TRUE is part of changing the system: when a
  contract changes, its document changes in the same commit.
