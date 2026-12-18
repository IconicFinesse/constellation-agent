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
  status: string;
  tools: { name: string; gate: string; reach: string; handled: boolean }[];
  tiles: { id: string; title: string; icon: string; spans: number[] }[];
  hooks: string[];
  surfaces: string[];
  seams: string[];
  hasView: boolean;
  hasStore: boolean;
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

/** The vendored markdown parser (window import map: 'marked'). Module
 *  stores may import it for rendering; escape before parsing — see the
 *  agent module's markdown.ts for the sentinel discipline. */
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
