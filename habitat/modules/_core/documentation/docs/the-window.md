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
`bar_start`, its legacy `frame-menu` visual slot, the Dock's `dock-bar`,
the dashboard's panel stacks — or owns a routed page of its own. Routed
modules with a view are applications by default; the manifest's versioned
`shell` block declares launcher visibility, Settings-pane contributions,
typed commands, menus, and status entries, and the generated
**Applications** menu reads that registry live. The top bar itself is a
module (`_core/topbar`, 0.82.0): the shell offers it a single mount point
(the `shell-bar` seam) and it owns the bar's markup, styling, Constellation
menu, active-app menus, generated Applications menu, and typed status
cluster, hosting `bar_start`, `frame-menu`, `topbar-left`,
`topbar-center`, and `topbar-right` for everyone else. The Dock
(`_core/dock`, 0.109.0) fills the shell's `dock-bar` seam: persistent
applications with versioned pins/order and search over apps, Settings
pages, and commands. The Agent itself is a module with two mounts (Constellation OS Item 5):
the full Agent app is a first-class application registered through
`shell` (`app: true`, `launcher: true`, commands `open-agent` and
`open-agent-beside`), while the **citizen** surface remains the
draggable, compact floating presence above every page. Both mounts share
the conversation id (`ca2-agent-session`) and cross-mount session events;
the citizen keeps its own position/compact preferences
(`ca2-agent-presence`) independently of the app, and the Agent never
claims active-Space state — it reads `host.shell.activeSpace()` with the
`ca2-space` fallback, and Space instructions still arrive once on the
engine path. `openApp(id, { mode: 'beside' })` opens the shell-owned
beside pane beside the current app without coupling the Agent to the
neighbor's implementation; the Agent's context strip renders only
summaries with provenance published by declared context providers
(`host.shell.listContexts()`), offering only their permitted commands
through `runCommand`.

> Modules never touch the DOM outside their own root, never hold
> credentials, and never call the backend except through the
> brokered API the host hands their store. That discipline is what
> makes user-written modules safe to load.

## The host surface

Every store receives the host (`createStore(host)`): the brokered
API, navigation, toasts — and, since 0.78.0, the shared services:
`host.markdown` (the one renderer; modules carry no copies),
`host.ui` (toast + a promise-based confirm modal), `host.storage`
(the module's own server-persisted key-value state), `host.events` (coordination signals between modules), and `host.shell`
(applications, focused/beside opening, typed commands/menus/status,
declared context providers, Settings pages and pane mounting, chrome
insets, and Spaces bar state). The Module Contract doc
carries the details and the limits.

## The visual kit

All modules share one token sheet (colors, glass surfaces, the
starfield backdrop) and the self-hosted Material Symbols icon font.
A module that references a token the kit does not define is caught
by a permanent test in the backend suite.
