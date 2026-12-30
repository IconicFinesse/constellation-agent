# The Window

The window is a **module host**: a thin shell that discovers
modules, mounts their surfaces into seams, and brokers every call
they make to the backend. Almost nothing the user sees is built
into the shell — the dashboard, chat, spaces, admin, and settings
are all modules, most of them shipped editable L1 product source,
some written by the user or the agent into private L2.

## Module anatomy

| Part | File | Role |
| --- | --- | --- |
| Manifest | `module.yaml` | Identity, title, surfaces, declared tools |
| View | `view.html` | The surface's static skeleton |
| Store | `store.ts` | Behavior; compiled at load, cached |
| Style | `style.css` | Scoped by the module's root class |
| Server half | `server.ts` (optional) | Tools and hooks, broker-only |

## Seams and surfaces

A module contributes fragments to named seams — the top bar's
`bar_start`, its legacy `frame-menu` visual slot, the dashboard's
panel stacks — or owns a routed page of its own. Routed modules with
a view are applications by default; the manifest's versioned `shell`
block declares launcher visibility and Settings-pane contributions,
and the generated **Applications** menu reads that registry live.
The top bar itself is a module (`_core/topbar`, 0.82.0): the shell
offers it a single mount point (the `shell-bar` seam) and it owns the
bar's markup, styling, Applications menu, and holds badge, hosting
`bar_start`, `frame-menu`, and the general `topbar-left` /
`topbar-center` / `topbar-right` seams for everyone else. The agent
itself is a module with a second, special mount: the **citizen**
surface, the floating presence that lives above every page.

> Modules never touch the DOM outside their own root, never hold
> credentials, and never call the backend except through the
> brokered API the host hands their store. That discipline is what
> makes user-written modules safe to load.

## The host surface

Every store receives the host (`createStore(host)`): the brokered
API, navigation, toasts — and, since 0.78.0, the shared services:
`host.markdown` (the one renderer; modules carry no copies),
`host.ui` (toast + a promise-based confirm modal), `host.storage`
(the module's own server-persisted key-value state), `host.events`
(coordination signals between modules), and `host.shell` (the
application catalog/routes and typed Settings-pane host). The Module
Contract doc carries the details and the limits.

## The visual kit

All modules share one token sheet (colors, glass surfaces, the
starfield backdrop) and the self-hosted Material Symbols icon font.
A module that references a token the kit does not define is caught
by a permanent test in the backend suite.
