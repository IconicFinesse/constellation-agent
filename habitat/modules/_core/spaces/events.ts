// Shared event name for the spaces module's surfaces (canvas store,
// header cluster): the current space changed, or its record changed
// under the canvas (reload), possibly with a camera reset (rearrange).
// Rides host.events (0.78.0) — emit/on through the host, never raw
// window events.
export const SPACE_CHANGED_EVENT = 'ca2-space-changed';
