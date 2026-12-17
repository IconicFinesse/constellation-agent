// The 'ca:host' runtime module. Module stores import this specifier
// (resolved by the import map in index.html) for helper access; the
// primary door is the host argument passed to createStore(). The host
// registers the mounted module's API here for the mount's lifetime.
import type { ModuleHostApi } from './host.js';

export const HOST_API_VERSION = 1;

let current: ModuleHostApi | null = null;

export function __setCurrentHost(apiInstance: ModuleHostApi | null): void {
  current = apiInstance;
}

export function currentHost(): ModuleHostApi {
  if (!current) throw new Error('ca:host — no module is currently mounted');
  return current;
}

// Widgets (Phase 3 Step 3): a code widget's default export is built
// with defineWidget — an identity at runtime; the shape is the contract.
export interface WidgetDefinitionLike {
  title?: string;
  mount(el: HTMLElement, ctx: unknown): void | (() => void);
}

export function defineWidget<T extends WidgetDefinitionLike>(def: T): T {
  return def;
}
