# Constellation OS

Constellation OS is the operating-system layer of Constellation Agent:
the runtime that turns loaded modules into a desktop-like environment.
It is not a separate service or a second app. It is the versioned
`shell` contract plus the shipped core modules that implement the Menu
Bar, Dock, Desktop, Spaces, Settings, and the Agent's citizen and
full-app surfaces.

## The surfaces

| Surface | Shipped module | What it does |
| --- | --- | --- |
| **Menu Bar** | `_core/topbar` | Owns the bar, the Constellation menu, the active app's menus, the generated **Applications** menu, and the typed status cluster. Hosts `bar_start`, `topbar-left`, `topbar-center`, and `topbar-right` for contributions; `frame-menu` remains a legacy visual slot. |
| **Dock** | `_core/dock` | Persistent launcher and search over declared applications, Settings pages, and visible commands. Pins and order live in a versioned module KV record; **More** lists every remaining launcher app. |
| **Desktop** | `_core/dashboard` | CA's protected home: configurable widget instances, pinned app shortcuts, and edit mode. Not a Space and has no delete verb. |
| **Spaces** | `_core/spaces` | User-managed working contexts (Focus, Tiling, Canvas) holding widgets and hosted app surfaces with per-instance state. |
| **Settings** | `_core/settings` | Categorized, searchable host over contributed panes (`Account`, `Agent`, `AI & Models`, `System`, `Modules`). Mounts each pane with its contributing module's own API and isolates failures. |
| **Agent** | `_core/agent` | The full Agent application, the draggable citizen above pages, and the shell-owned beside pane. Shows concise context summaries with provenance and exposes safe shell operator tools. |

Any routed module with a view becomes an application unless it opts
out. Modules can also offer Desktop/Space widgets and contribute
Settings panes, commands, menus, status entries, and context providers.
Everything composes through declared contracts — modules do not reach
into the Menu Bar, Dock, or Settings DOM.

## How a module plugs in

Declare `shell` (version 1) in `module.yaml`. The loader validates it
strictly; unknown fields, bad versions, undeclared command references,
unsafe routes, and missing files fail validation.

| Field | Purpose |
| --- | --- |
| `app` | Build an application for this module's routed view. Defaults to whether a `view` exists. |
| `launcher` | List the app in the Applications menu and Dock search. Defaults to `app`; `launcher: false` keeps the route addressable without listing it. |
| `settings[]` | Contribute one or more Settings panes (`id`, `title`, `category`, `keywords`, `view`, `store`). Root-level pane files mount with this module's brokered API. |
| `commands[]` | Typed commands for menus, Dock search, and shortcuts. Actions are safe `route` (`#/…`), allowlisted `system` (`about`, `sign-out`), or namespaced `event`. |
| `menus[]` | Attach command ids to this app's Menu Bar menu while the app is active. |
| `status[]` | Declare typed status entries; publish live value, tone, and visibility with `host.shell.publishStatus`. |
| `context[]` | Declare concise Agent-visible context providers; publish summaries with `host.shell.publishContext` (only this module's own commands may be offered as actions). |

A short example:

```yaml
shell:
  version: 1
  app: true
  launcher: true
  commands:
    - id: open
      title: Open Star Log
      action:
        kind: route
        route: "#/m/brauk/starlog"
  menus:
    - id: starlog
      title: Star Log
      commands: ["open"]
  context:
    - id: starlog
      title: Star Log context
      commands: ["open"]
```

For Desktop/Space cards, declare `widgets:` and place fragments at
`ext/widgets/<id>.html` (stores receive `host.widget`). Spaces can host
applications as surfaces; `instances:` (`multi` default, `singleton`)
controls whether a module may appear more than once in the same Space.

## Talking to the OS at runtime

Every store gets `host.shell` from `createStore(host)`:

- **Apps and the beside pane** — `listApps()`, `openApp(id, { mode: 'focused' | 'beside' })`, `closeBeside()`, `besideApp()`, `activeApp()`, `onActiveApp(handler)`.
- **Commands, menus, status** — `listCommands()`, `runCommand(id)`, `listMenus()`, `listActiveMenus()`, `listStatus()`, `publishStatus(id, value)`, `onStatus(handler)`.
- **Agent context** — `listContexts()`, `publishContext(id, value)`, `clearContext(id)`, `onContexts(handler)`. Publish only a concise summary and declared action ids; never private data. Clear on unmount.
- **Settings** — `listSettings()`, `openSettings(ownerId, paneId)`, `mountSettingsPane(target, ownerId, paneId)`.
- **Chrome and Spaces** — `chrome()` (Menu Bar/Dock insets), `spaceOpen()` / `setSpaceOpen(open)` / `onSpaceOpen(handler)`, `activeSpace()` / `setActiveSpace(context)` / `onActiveSpace(handler)`, and `mountSurface(target, request)`.

`host.shell` is the only supported way to open apps, run commands,
publish OS state, or mount declared panes. Do not look up shell DOM
elements or duplicate routes and menus.

## Start from a working example

The fastest way to build an OS-integrated module is the `composite`
authoring preset. Call `module_scaffold` with a name and
`preset: "composite"`: it creates an app, Settings pane, Desktop widget,
menu command, context provider, and safe tool that share state. The
shipped `_core/reference` module is the worked product example.

A quick checklist:

1. Start from `module_scaffold` (or copy a preset in the authoring kit).
2. Declare the surfaces you need in `shell:`; add `widgets:` if the module offers Desktop/Space cards.
3. Implement live state with `host.shell.publishStatus` and `publishContext`, and clear context on unmount.
4. Keep to stable routes (`#/m/<author>/<name>`), the brokered API, and your own root DOM.
5. Rescan and check Admin → Modules plus the Applications menu, Dock, Settings, and Agent context strip.
6. To change a shell surface itself (Menu Bar, Dock, Desktop, Spaces, Settings, Agent), edit the shipped `_core` module in L1 product source through a validated changeset — never a private fork.

## Where the code and contract live

- **OS surface modules:** shipped `_core` modules, especially `topbar`, `dock`, `dashboard`, `spaces`, `settings`, and `agent`.
- **Manifest validation:** `backend/src/modules.ts` (`validateShellDeclaration`).
- **Window host and `host.shell`:** `window/src/host.ts` and `backend/module-types/ca-host.d.ts`.
- **Guides:** [The Module Contract](docs/module-contract.md), [The Window](docs/the-window.md), [Spaces and Widgets](docs/spaces-and-widgets.md), [The Desktop](docs/dashboard.md), and [Authoring Modules](docs/authoring.md).
- **Authoring kit:** `L1/authoring/development/SKILL.md` and `window-half.md`; `presets/composite/` is the complete example.
- **Layers:** shipped `_core` product source lives in L1 `/l1/system`; private modules and state live in L2 `/l1`; L0 `/opt/ca` is the read-only program and carries no product modules.
