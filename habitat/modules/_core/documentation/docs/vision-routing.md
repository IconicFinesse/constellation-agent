# Dedicated Vision Routing (0.107.0)

Dedicated vision routing lets a text-only main model hand a **whole model
call** to a vision-capable model whenever an eligible image is on the wire.
Images are never captioned into prose, and the main model is never silently
asked to pretend it saw one.

## Two paths, one precedence order

1. **Main vision on** (`vision: true`) — the main model accepts images; every
   image materializes into its message and dedicated settings stay idle.
2. **Dedicated routing active** — main vision is off, `visionEnabled` is true
   and `visionModel` is non-empty. A call carrying a fresh, readable eligible
   image goes to the dedicated endpoint/model.
3. **Neither** — existing text-only behavior, unchanged.

Main vision always wins. With neither path, `view_image` and `screenshot`
still return an honest refusal rather than claiming to show an image.

## Configuration (`config.json`, private L2 root)

These four keys are the Model Manager contract:

| Key | Default | Meaning |
| --- | --- | --- |
| `visionEnabled` | `false` | Enable dedicated routing when main vision is off |
| `visionProviderUrl` | `""` | Dedicated full chat-completions URL; blank reuses the main endpoint |
| `visionModel` | `""` | Exact model id for image-bearing calls; blank/disabled means no route |
| `visionContextWindow` | `0` | Dedicated model's token window; `0` selects the 128,000-token backend default |

The four keys are read fresh from `config.json` at the start of every turn,
so saving them in Model Manager applies on the next turn without a restart.
Wrong-typed or malformed values fall back safely. `visionContextWindow: 0`
means **128,000**, not "disable compaction": the dedicated model must never
inherit the main model's possibly larger window.

The dedicated endpoint reuses the one stored provider key. It must speak the
same OpenAI-style chat-completions protocol and accept `tools`/`tool_calls`.
A different provider needing a separate key is outside this contract.

## Per-call routing and tools

Routing is evaluated for each model invocation, not fixed for the whole turn:

- an attachment-bearing call with a fresh readable image routes dedicated;
- a later text follow-up keeps routing dedicated while its image remains
  inside `visionMaxAgeMessages`, then returns to main when the image ages out;
- if the main model invokes `view_image` or `screenshot`, that tool runs, its
  image reference enters history, and the **next** model call routes dedicated;
- text-only invocations stay on main.

Routed calls retain the full tool payload. If the dedicated model rejects a
combination of images and tools, the provider's error is surfaced honestly.
There is no same-call fallback to the text-only main model, and no captioning.

The route's model appears in the stable system prefix (`Model: <name>`), so
its prefix digest differs from the main route. Compaction uses the effective
route window; compactor extraction remains on the main model or
`compactionModel`. Route selection is reconciled against the post-compaction
wire before dispatch.

## Record and status

Each `assistant-turn` trail step records `route` (`main` or `vision`), the
actual `model`, and effective `contextWindow`; the turn record and prompt
snapshot use the first model call's truth. `GET /api/sessions/:id/usage`
reports the last invocation's routed model/window for the context card.

`GET /api/admin/vision` returns the effective no-secret view:
`{ ok, mainVision, dedicated: { enabled, configured, model, providerHost,
contextWindow, defaultContextWindow }, active }`. It is admin-authenticated
like every API route.

## Boundaries

- Stored history remains reference-only; image bytes never persist in session
  records or prompt snapshots.
- `/api/test/call` stays on the main model and sends no images.
- `_core/settings` keeps editing the main provider and main `vision` flag; the
  dedicated record belongs to Model Manager.
- Promotion of `brauk/model-manager` to `_core` and multi-key providers are
  separate future work.
