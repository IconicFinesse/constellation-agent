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
  tiles: { id: string; title: string; icon: string; spans: number[] }[];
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
}

export interface ModuleShell {
  version: 1;
  application: boolean;
  launcher: boolean;
  settings: SettingsPaneContribution[];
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

export interface ShellService {
  /** Launcher-visible, loaded applications in stable alphabetical order. */
  listApps(): Promise<ShellAppInfo[]>;
  /** Open a declared application through its stable module route. */
  openApp(id: string): Promise<boolean>;
  /** Application identity for the currently mounted route, if it is an app. */
  activeApp(): ShellAppInfo | null;
  /** Subscribe to route application identity; returns an unsubscribe function. */
  onActiveApp(handler: (app: ShellAppInfo | null) => void): () => void;
  /** Mount one declared Settings pane using its contributor's own store/API. */
  mountSettingsPane(target: HTMLElement, ownerId: string, paneId: string): Promise<SettingsPaneMount>;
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

export interface ModuleHostApi {
  moduleId: string;
  api: BrokeredApi;
  navigate(route: string): void;
  /** Show a transient toast (the window's notification voice). */
  toast(message: string, kind?: 'info' | 'success' | 'error'): void;
  /** Dashboard tiles (Makeover Step 3): fill every [data-tile]
   *  placeholder under root with its owner's tile fragment and mount
   *  the panel stores the fragments carry. */
  composeTiles(root: HTMLElement): Promise<void>;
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
}

export interface WidgetDefinition {
  /** Optional display title; the canvas header shows it. */
  title?: string;
  /** Render into the cell. May return a cleanup function, called when
   *  the canvas re-renders or the widget leaves the space. */
  mount(el: HTMLElement, ctx: WidgetContext): void | (() => void);
}

export declare function defineWidget(def: WidgetDefinition): WidgetDefinition;
