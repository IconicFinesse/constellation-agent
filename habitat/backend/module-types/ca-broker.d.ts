// The brokered surface a module's server half is written against.
// A server half receives exactly this — namespaced storage, the tool-handler
// registry, the hook registry, a log — and nothing else: the loader refuses
// every other import (Phase 2B, D-2B-10). Modules import this file's types
// from 'ca:broker'; at runtime that specifier resolves to a version marker
// only, because the live broker arrives as register()'s argument.

export const BROKER_VERSION: 1;

export interface ModuleStorage {
  read(relPath: string): Promise<string | null>;
  write(relPath: string, content: string): Promise<void>;
  list(relPath?: string): Promise<string[]>;
  delete(relPath: string): Promise<void>;
}

export interface ToolCallContext {
  storage: ModuleStorage;
  log(message: string): void;
}

export type ToolHandler = (args: Record<string, unknown>, ctx: ToolCallContext) => Promise<string>;

export type HookPoint = 'prompt:start' | 'prompt:end' | 'dispatch:pre' | 'dispatch:post';

export interface PromptHookContext { sessionId: string; userText: string; model: string }
export interface DispatchHookContext { tool: string; args: Record<string, unknown>; resultText?: string; status?: string }

export type HookHandler =
  | ((ctx: PromptHookContext) => Promise<string | string[] | void>)
  | ((ctx: DispatchHookContext) => Promise<string | void>);

export interface ModuleBroker {
  moduleId: string;
  storage: ModuleStorage;
  tools: { handle(name: string, handler: ToolHandler): void };
  hooks: { on(point: HookPoint, handler: HookHandler): void };
  log(message: string): void;
}
