// The window-side host surface a module's store is written against.
// The store receives this as createStore(host)'s argument; the 'ca:host'
// specifier also resolves at runtime (import map) for helper access.
// The brokered API is the only door: stores never fetch the backend
// except through it, and never hold truth — every read re-derives from
// the backend's records, exactly like the shell itself.

export const HOST_API_VERSION: 1;

export interface ModuleInfo {
  id: string;
  author: string;
  name: string;
  title: string;
  description: string;
  icon: string;
  color: string;
  forkedFrom?: string | null;
  status: string;
  tools: { name: string; gate: string; reach: string; handled: boolean }[];
  widgets: {
    id: string; title: string; description: string; icon: string; spans: number[];
    multiple: boolean; config: {
      key: string; label: string; type: 'text' | 'textarea' | 'toggle' | 'select' | 'number';
      default?: string | number | boolean; options?: string[]; placeholder?: string; description?: string;
    }[]; companion: boolean;
  }[];
  instances?: 'multi' | 'singleton';
  hooks: string[];
  surfaces: string[];
  seams: string[];
  hasView: boolean;
  hasStore: boolean;
  shell?: ModuleShell;
}

export interface SettingsPaneContribution {
  id: string;
  title: string;
  description: string;
  icon: string;
  order: number;
  view: string;
  store: string | null;
  category: string;
  keywords: string[];
}

export interface ShellCommandAction {
  kind: 'route' | 'system' | 'event';
  route?: string;
  system?: string;
  event?: string;
}

export interface ShellCommandInfo {
  id: string;
  localId: string;
  ownerId: string;
  ownerTitle: string;
  title: string;
  description: string;
  icon: string;
  category: string;
  order: number;
  shortcut: string;
  keywords: string[];
  visible: boolean;
  enabled: boolean;
  action: ShellCommandAction;
}

export interface ShellMenuInfo {
  id: string;
  localId: string;
  ownerId: string;
  ownerTitle: string;
  title: string;
  order: number;
  commands: ShellCommandInfo[];
}

export interface ShellStatusValue {
  text?: string;
  tone?: 'info' | 'success' | 'warning' | 'error';
  visible?: boolean;
}

export interface ShellStatusInfo {
  id: string;
  localId: string;
  ownerId: string;
  ownerTitle: string;
  title: string;
  description: string;
  icon: string;
  order: number;
  visible: boolean;
  command: ShellCommandInfo | null;
  value: ShellStatusValue | null;
}

export interface ShellSettingsInfo extends SettingsPaneContribution {
  fullId: string;
  ownerId: string;
  ownerTitle: string;
  ownerIcon: string;
  route: string;
}

export interface ShellChrome {
  top: number;
  bottom: number;
}

export interface ShellSpaceContext {
  id: string;
  mode?: 'canvas' | 'focus' | 'tiling';
  focused?: string | null;
  surface?: string | null;
}

export interface SurfaceContext {
  spaceId: string;
  instanceId: string;
  owner: string;
  kind: 'app' | 'module-widget' | 'space-native-widget';
  widgetId?: string;
  config?: Record<string, unknown>;
  title?: string;
}

export interface SurfaceMountRequest {
  spaceId: string;
  instanceId: string;
  owner: string;
  kind: 'app' | 'module-widget' | 'space-native-widget';
  widgetId?: string;
  config?: Record<string, unknown>;
  title?: string;
}

export interface SurfaceMount {
  mounted: boolean;
  error?: string;
  unmount(): void;
}

export interface ModuleShell {
  version: 1;
  application: boolean;
  launcher: boolean;
  settings: SettingsPaneContribution[];
  commands: {
    id: string; title: string; description: string; icon: string; category: string; order: number;
    shortcut: string; keywords: string[]; visible: boolean; enabled: boolean; action: ShellCommandAction;
  }[];
  menus: { id: string; title: string; order: number; commands: string[] }[];
  status: { id: string; title: string; description: string; icon: string; order: number; visible: boolean; command: string | null }[];
  context: { id: string; title: string; description: string; commands: string[] }[];
}

export interface ShellAppInfo {
  id: string;
  author: string;
  name: string;
  title: string;
  description: string;
  icon: string;
  route: string;
}

export interface SettingsPaneMount {
  mounted: boolean;
  error?: string;
  unmount(): void;
}

export interface ShellAppOpenOptions {
  /** 'focused' (default) routes to the app; 'beside' docks the app next to
   *  the current application without coupling either app's implementation. */
  mode?: 'focused' | 'beside';
}

export interface ShellContextValue {
  /** Concise, non-private summary contributed by the provider. */
  summary: string;
  /** Permitted same-module command ids (declared in shell.context[].commands). */
  actions?: string[];
}

export interface ShellContextProvenance {
  ownerId: string;
  ownerTitle: string;
  contextId: string;
  providerTitle: string;
}

export interface ShellContextInfo {
  id: string;
  contextId: string;
  ownerId: string;
  ownerTitle: string;
  title: string;
  description: string;
  summary: string;
  actions: ShellCommandInfo[];
  provenance: ShellContextProvenance;
}

export interface ShellService {
  /** Launcher-visible, loaded applications in stable alphabetical order. */
  listApps(): Promise<ShellAppInfo[]>;
  /** Open a declared application focused (default) or docked beside the
   *  current app via the shell-owned beside pane. */
  openApp(id: string, options?: ShellAppOpenOptions): Promise<boolean>;
  /** Close the shell-owned beside pane, if open. */
  closeBeside(): void;
  /** The app currently shown in the beside pane, if any. */
  besideApp(): ShellAppInfo | null;
  /** Application identity for the currently mounted route, if it is an app. */
  activeApp(): ShellAppInfo | null;
  /** Subscribe to route application identity; returns an unsubscribe function. */
  onActiveApp(handler: (app: ShellAppInfo | null) => void): () => void;
  /** Mount one declared Settings pane using its contributor's own store/API. */
  mountSettingsPane(target: HTMLElement, ownerId: string, paneId: string): Promise<SettingsPaneMount>;
  /** Loaded commands from every module's validated shell declaration. */
  listCommands(): Promise<ShellCommandInfo[]>;
  /** Run a command by its stable owner-qualified id. Disabled commands refuse. */
  runCommand(id: string): Promise<boolean>;
  /** Loaded menu contributions (owner-qualified). */
  listMenus(): Promise<ShellMenuInfo[]>;
  /** Menus attached to the currently active application's owning module. */
  listActiveMenus(): Promise<ShellMenuInfo[]>;
  /** Typed status entries with any live values published by their owners. */
  listStatus(): Promise<ShellStatusInfo[]>;
  /** Publish live value/visibility for one status entry declared by this module. */
  publishStatus(statusId: string, value: ShellStatusValue): void;
  /** Subscribe to status value changes; returns the unsubscribe function. */
  onStatus(handler: () => void): () => void;
  /** Live context summaries with explicit provenance. Only summaries
   *  currently published by an available provider are returned. */
  listContexts(): Promise<ShellContextInfo[]>;
  /** Publish/refresh this module's declared context summary and permitted actions. */
  publishContext(contextId: string, value: ShellContextValue): Promise<boolean>;
  /** Clear this module's published context summary (provider unavailable). */
  clearContext(contextId: string): void;
  /** Subscribe to context summary changes; returns the unsubscribe function. */
  onContexts(handler: () => void): () => void;
  /** All declared Settings pages/panes from loaded modules. */
  listSettings(): Promise<ShellSettingsInfo[]>;
  /** Open System Settings at a stable page route. */
  openSettings(ownerId: string, paneId: string): Promise<boolean>;
  /** Shell chrome insets for collision-aware placement. */
  chrome(): ShellChrome;
  /** Whether a Space is open (bar ownership state). */
  spaceOpen(): boolean;
  /** Set the Space-open bar state (explicit shell API, no DOM lookup). */
  setSpaceOpen(open: boolean): void;
  /** Subscribe to Space-open state changes. */
  onSpaceOpen(handler: (open: boolean) => void): () => void;
  /** Explicit active Space context (id/mode/focused/surface); null when none. */
  activeSpace(): ShellSpaceContext | null;
  /** Set or clear the active Space context (typed shell state). */
  setActiveSpace(context: ShellSpaceContext | null): void;
  /** Subscribe to active Space context changes. */
  onActiveSpace(handler: (context: ShellSpaceContext | null) => void): () => void;
  /** Mount one full app module as a Space surface using the same brokered
   *  owner API/URLs/CSS as its normal route, with a distinct per-instance
   *  store and SurfaceContext. Validated against loaded apps; no iframes. */
  mountSurface(target: HTMLElement, request: SurfaceMountRequest): Promise<SurfaceMount>;
}

export interface BrokeredApi {
  get<T = unknown>(path: string): Promise<T>;
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
  del<T = unknown>(path: string): Promise<T>;
  put<T = unknown>(path: string, body?: unknown): Promise<T>;
  /** Fetch a path as a file download (Fidelity Step 7): the response
   *  body lands in the browser as `filename`, auth included. */
  download(path: string, filename: string): Promise<void>;
  moduleFile(rel: string): Promise<string>;
  /** The module's own server-half storage, READ-ONLY (Phase 4):
   *  no argument (or a directory path) lists it; a file path reads
   *  it. Confined to this module's storage — there is no way to
   *  name another module's. */
  moduleStorage(rel?: string): Promise<ModuleStorageListing | ModuleStorageRead>;
  modules(): Promise<ModuleInfo[]>;
  /** POST a body and receive the response as a stream of text chunks
   *  (the chat feed is SSE; the consumer parses). Rejects on HTTP errors;
   *  an aborted signal ends the stream quietly. */
  stream(path: string, body: unknown, onText: (chunk: string) => void, signal?: AbortSignal): Promise<void>;
}

export interface ModuleStorageListing {
  ok: true;
  path: string;
  entries: { name: string; dir: boolean; size: number }[];
}

export interface ModuleStorageRead {
  ok: true;
  file: { path: string; content?: string; size?: number; truncated?: boolean; binary?: boolean };
}

/** The vendored markdown parser (window import map: 'marked'). Prefer
 *  host.markdown.render (0.78.0) — the host owns the sentinel
 *  discipline; import 'marked' directly only if you truly need the
 *  raw parser, and never let its output reach the DOM unescaped. */
declare module 'marked' {
  export const marked: { parse(src: string): string };
}

/** Instance context for a Desktop/Space widget store mount (0.110.0):
 *  present when the store is mounted from a [data-widget-instance]
 *  surface, so one module can serve two differently configured placements
 *  without sharing state. The store still receives only its owner's
 *  brokered API. */
export interface WidgetSurfaceContext {
  kind: 'desktop-widget' | 'space-widget';
  instanceId: string;
  config: Record<string, unknown>;
  /** Owning application module id when the widget is a companion. */
  ownerApp: string | null;
}

export interface ModuleHostApi {
  moduleId: string;
  api: BrokeredApi;
  navigate(route: string): void;
  /** Show a transient toast (the window's notification voice). */
  toast(message: string, kind?: 'info' | 'success' | 'error'): void;
  /** Desktop/Space widget instances (0.110.0): fill every [data-tile]
   *  placeholder under root with its owner's widget fragment and mount
   *  the panel stores the fragments carry. Stale/disconnected panel
   *  stores are unmounted first; a failed widget becomes a named failed
   *  surface and never breaks its siblings. */
  composeTiles(root: HTMLElement): Promise<void>;
  /** Context for the currently mounted widget instance, when this store
   *  was mounted from a widget surface; undefined for page/seam mounts. */
  widget?: WidgetSurfaceContext;
  /** The one markdown renderer (0.78.0): sentinel-discipline, returns
   *  an element to appendChild — never innerHTML its output yourself.
   *  'widget' is the YAML-widget-body CSS family; default 'message'. */
  markdown: {
    render(text: string, variant?: 'message' | 'widget'): HTMLElement;
  };
  /** Shared UI primitives (0.78.0): toast is the same voice as
   *  host.toast; confirm is a promise-based modal — true only when
   *  the user picks Confirm (Escape / backdrop / Cancel are false). */
  ui: {
    toast(message: string, kind?: 'info' | 'success' | 'error'): void;
    confirm(message: string): Promise<boolean>;
  };
  /** This module's own key-value state (0.78.0), persisted by the
   *  backend under module-data/<author>/<name>/kv/ — a module can
   *  only address its own namespace. Keys: ^[a-z0-9][a-z0-9._-]*$
   *  (≤128 chars); values: any JSON value up to 64 KB serialized.
   *  get resolves null for a missing key. */
  storage: {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
    remove(key: string): Promise<void>;
  };
  /** Coordination signals between modules (0.78.0): a thin typed
   *  wrapper over window events. Cross-module names follow
   *  <author>.<module>.<event>; signals carry small details, never
   *  data or state. on() returns the unsubscribe function. */
  events: {
    emit(name: string, detail?: unknown): void;
    on(name: string, handler: (detail: unknown) => void): () => void;
  };
  /** OS shell services (0.108.0): application catalog/routes and typed
   *  Settings-pane hosting. Pane mounts run with the contributor's API. */
  shell: ShellService;
  /** Per-surface-instance context when this store is mounted as a Space
   *  app surface (OS Item 4); undefined for route/seam/Settings mounts. */
  surface?: SurfaceContext;
}

export interface ModuleStore {
  mount(el: HTMLElement): void | Promise<void>;
  unmount?(): void;
}

export type CreateStore = (host: ModuleHostApi) => ModuleStore;

export declare function currentHost(): ModuleHostApi;

// ------------------------------------------------------------- widgets
// A code widget (Phase 3 Step 3) is a module in miniature: a single
// TypeScript file in a space's widgets/ folder, compiled by the same
// machinery as module stores. It exports its definition as the default
// export, built with defineWidget. The host mounts it into its canvas
// cell with a context carrying the same brokered API modules get.

export interface WidgetContext {
  host: ModuleHostApi;
  spaceId: string;
  widgetId: string;
  /** Surface instance id (OS Item 4); equal to widgetId for native widgets
   *  migrated from the legacy layout model. */
  instanceId?: string;
}

export interface WidgetDefinition {
  /** Optional display title; the canvas header shows it. */
  title?: string;
  /** Render into the cell. May return a cleanup function, called when
   *  the canvas re-renders or the widget leaves the space. */
  mount(el: HTMLElement, ctx: WidgetContext): void | (() => void);
}

export declare function defineWidget(def: WidgetDefinition): WidgetDefinition;
