# The Engine and the Trail

## The turn loop

A turn is one state model, end to end:

1. The session history is saved **before** the model call.
2. Prompt hooks fire (once per turn); space instructions splice in.
3. The model streams; tool calls dispatch as they complete.
4. The reply settles; history is saved again.

There is **no watchdog and no iteration cap**. Turns end by
answering, erroring, being stopped, or holding at the consent gate.
A hold detaches from the client's connection — closing the tab is
not a decision, and the turn completes when the decision arrives.

## The consent gate

Tools carry a risk class. Safe tools dispatch immediately; gated
tools (deletes, and whatever modules declare as gated) park in the
gate until the admin decides. Every hold, decision, and wait time
lands in the trail.

## The trail

The trail is the durable record: JSONL in L2 `engine-log/`, validated
on write and on read, ring-pruned with started/finished pairs kept
together. It is content-free by design — facts about calls (model,
tokens, timings, outcomes), never message text. If the window and
the trail disagree, the trail is right.

## run_code

Code runs only through the sandbox runner sidecar — the one
component holding the Docker socket, behind a three-operation API.
Sandboxes are disposable, non-root, network-off containers; their
environment carries no secrets, ever.
