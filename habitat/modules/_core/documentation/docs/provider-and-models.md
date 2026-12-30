# Provider and Models

Constellation Agent talks to one model provider over an
OpenAI-compatible chat-completions endpoint. Three values define the
connection, and all three are managed from **Settings**:

| Setting | Where it lives | Notes |
| --- | --- | --- |
| Endpoint URL | L2 private `config.json`, overridable in Settings | The full chat-completions URL — the transport posts to it verbatim |
| Model | L2 private `config.json`, overridable in Settings | Sent as the request's `model` field |
| API key | The private `.service/` corner, write-only | Stored on the server, never returned by any API, never shown again |

## How overrides layer

The base values sit in `config.json` in the private L2 root
(`/l1/config.json`), which is the admin's own file. Editing the endpoint
or model in Settings writes an override into the service corner
(`.service/provider-config.json`) instead — the service may only write
its own corner — and the override wins over the base file. The change
takes effect on the next turn; no restart.

> The key is different from the other two: it is a secret, so it has
> its own endpoint and its own storage, and the UI can only replace
> it, never read it back.

## Testing the connection

The **Test call** button in Settings makes one small, real model
call and reports time-to-first-token and generation speed. It spends
a negligible amount of provider credit and proves the endpoint, the
model, and the key all work together — the same path a chat turn
takes, minus the conversation.

## Dedicated vision

The main connection above can stay on a text-only model while image-bearing
calls route to a separate vision model through the `vision*` keys in the
private L2 `config.json` (managed by the private Model Manager module). Main
`vision` wins when on; otherwise only a call carrying a fresh readable image
goes to the dedicated endpoint/model. The dedicated endpoint reuses the same
stored provider key and must accept OpenAI-style tools and images. Full
contract: [Dedicated Vision Routing](docs/vision-routing.md).

## See also

- [Dedicated Vision Routing](docs/vision-routing.md) for the second model
  and per-call image routing.
- [Runtime and Config](docs/runtime-config.md) for every config key.
- [The Engine and the Trail](docs/engine-and-trail.md) for what a
  turn does with the provider once connected.
