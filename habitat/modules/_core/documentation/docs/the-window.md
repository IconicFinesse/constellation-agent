# The Window

The window is a **module host**: a thin shell that discovers
modules, mounts their surfaces into seams, and brokers every call
they make to the backend. Almost nothing the user sees is built
into the shell — the dashboard, chat, spaces, admin, and settings
are all modules, most of them shipped, some written by the user or
the agent into the writable layer.

## Module anatomy

| Part | File | Role |
| --- | --- | --- |
| Manifest | `module.yaml` | Identity, title, surfaces, declared tools |
| View | `view.html` | The surface's static skeleton |
| Store | `store.ts` | Behavior; compiled at load, cached |
| Style | `style.css` | Scoped by the module's root class |
| Server half | `server.ts` (optional) | Tools and hooks, broker-only |

## Seams and surfaces

A module contributes fragments to named seams — the header's
`bar_start`, the page menu, the dashboard's panel stacks — or owns
a routed page of its own. One module may do both. The agent itself
is a module with a second, special mount: the **citizen** surface,
the floating presence that lives above every page.

> Modules never touch the DOM outside their own root, never hold
> credentials, and never call the backend except through the
> brokered API the host hands their store. That discipline is what
> makes user-written modules safe to load.

## The visual kit

All modules share one token sheet (colors, glass surfaces, the
starfield backdrop) and the self-hosted Material Symbols icon font.
A module that references a token the kit does not define is caught
by a permanent test in the backend suite.
