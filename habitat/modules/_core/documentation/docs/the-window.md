# The Window

The window is a **module host**: a thin shell that discovers
modules, mounts their surfaces into seams and shell services, and
brokers every call they make to the backend. Almost nothing the user
sees is built into the shell — the Menu Bar, Dock, Desktop, Spaces,
Agent, Settings, Admin, and documentation are all modules, most of
them shipped editable L1 product source, some written by the user or
the agent into private L2. The window host itself supplies the sign-in
screen, the stage, the two shell seam hosts (`shell-bar` and `dock-bar`),
the citizen mount, and the brokered services below.

## Module anatomy

| Part | File | Role |
| --- | --- | --- |
| Manifest | `module.yaml` | Identity, title, surfaces, tools, widgets, `shell` presentation |
| View | `view.html` | The surface's static skeleton |
| Store | `store.ts` | Behavior; compiled at load, cached |
| Style | `style.css` | Scoped by the module's root class |
| Server half | `server.ts` (optional) | Tools and hooks, broker-only |
| Widgets | `ext/widgets/<id>.html` | Desktop/Space widget fragments (optional store via `data-panel-store`) |

## Seams and shell surfaces

A module contributes fragments to named seams (`ext/html/<seam>/*.html`,
ordered by `data-order`) or owns a routed page of its own. The shell
opens two seams: `shell-bar`, filled by the Menu Bar module
(`_core/topbar`), and `dock-bar`, filled by the Dock module
(`_core/dock`, 0.109.0). The Menu Bar owns the bar's markup, styling,
Constellation menu, active-application menus, generated Applications
menu, and typed status cluster, and hosts `bar_start`, the legacy
`frame-menu` visual slot, `topbar-left`, `topbar-center`, and
`topbar-right` for everyone else. The Dock is persistent outside the
router stage and searches declared applications, Settings pages, and
commands; its versioned pins/order record lives in module KV. Since
0.115.0 the Dock opens with seven pinned apps (Spaces, Agent, Files,
Documentation, Time Travel, Approvals, Settings) plus a **More**
popover for every other launcher app, so no launcher app is hidden;
Dock prefs migrate v1 → v2 without dropping pins.

The Desktop does not use panel seams: modules offer widget types through
`module.yaml`'s `widgets:` and `ext/widgets/<id>.html` fragments, and
`_core/dashboard` composes them with the protected layout record. Space
widgets and hosted app surfaces follow the Spaces contract. A routed
module with a view is an application by default; the manifest's
versioned `shell` block declares launcher visibility, Settings-pane
contributions, typed commands, menus, status entries, and context
providers, and the generated **Applications** menu and Dock read that
registry live. Settings (`_core/settings`) is a categorized, searchable
host over declared panes (`Account`, `Agent`, `AI & Models`, `System`,
`Modules`) that mounts each pane's view/store with the contributing
module's own brokered API and isolates pane failures.

The Agent itself is a module with two mounts (Constellation OS Item 5):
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
through `runCommand`. The Agent also has safe shell operator tools
(`shell_list`, `shell_open_app`, `shell_run_command`) that validate
against the same app/command registry and deliver open/run intents
through the in-memory `/api/shell/intents` queue polled by the connected
window; layout and configuration mutations remain gated.

Accessibility polish (0.114.0): keyboard-only paths cover Space Canvas
move/resize and Agent chat-image open, the skip link targets the active
main region, focus rings use the shared `--os-focus-ring`, active states
are not color-only, `prefers-reduced-motion` disables shell transitions,
and <=480px breakpoints stack without horizontal overflow.

Shell polish (0.115.0): the shell measures the real Dock height with a
ResizeObserver and writes `--os-dock-height` / `--os-dock-clearance`,
reserving room for the Dock plus the compact Agent composer
(`--os-citizen-clearance`) so wrapped or More-capable layouts never clip
page endings. Admin tabs carry names, tooltips, tab semantics, and
arrow/Home/End keys; Settings navigation wraps at <=800px instead of
clipping; topbar frame-menu links get `aria-current="page"` on their
active route; Browser defaults to `launcher: false` on the web (its route
stays addressable until a native desktop shell exists).

Layout fill (0.121.1): the same shell measurement also writes the real
top-bar bottom (`--os-bar-inset`) and the Dock's top edge
(`--os-dock-inset`). The Desktop spans exactly between the two bars at
full window width and the Files list flexes into its content box instead
of a fixed 70vh cap, so both follow the measured chrome instead of the
static clearance tokens. Files fill (0.121.2): the Files root ends at the
Dock's top edge (`--os-dock-inset`) with a cancelling bottom margin, so
the list runs the full height above the Dock.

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
(coordination signals between modules), and `host.shell`
(applications, focused/beside opening, typed commands/menus/status,
declared context providers, Settings pages and pane mounting, chrome
insets, Space-open and active-Space state, and validated Space-surface
mounting). Widget stores also receive `host.widget` (`kind`,
`instanceId`, `config`, `ownerApp`), and Space app surfaces receive
`host.surface`; both are undefined for ordinary route mounts. The
Module Contract doc carries the details and the limits.

## The visual kit

All modules share one token sheet (colors, glass surfaces, the
starfield backdrop, and the shared `--os-*` chrome tokens) and the
self-hosted Material Symbols icon font. A module that references a
token the kit does not define is caught by a permanent test in the
backend suite.
