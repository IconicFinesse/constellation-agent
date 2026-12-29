import type { ModuleHostApi, ModuleStore } from 'ca:host';
import { createStore as createBaseStore } from './store.js';

// L1 fork (2026-12-29): compact-mode dynamic positioning.
// The routed/chat store (store.ts) lays out the OPEN panel from the avatar
// with continuous blended geometry (computeGeom / layoutPanel). Compact mode
// used the flex row + dock class, and the drag handler only refreshed the
// dock side on pointerup — so the compact column snapped on drop instead of
// tracking the avatar the way the expanded panel does.
// This entry wraps the base store and gives the compact column the SAME
// avatar-anchored blended geometry, updated every pointermove while the
// avatar/grip is dragged (and snapped with the same short transition on
// drop). citizen.html's inline style makes `.citizen-compact` absolute so
// its box is computed here instead of laid out by the cluster flex row.
// The reply bubble blends vertically too: as the vertical factor crosses the
// band, its `top` slides continuously from above the pill (lower half) to
// below the pill (upper half) — no instant class flip — and ResizeObserver
// keeps it positioned when the preview appears/resizes.
// L1 fork (2026-12-29d): the wrapper also watches the cluster's edge-* class
// so the compact column re-fits the moment a hidden avatar is restored by a
// path other than the wrapper's own pointerup (press-to-restore, keyboard,
// viewport resize, persisted state on load).

const GAP = 10;
const EDGE = 8;
const BAND_Y = 160;
const BAND_X = 160;
const MIN_COMPACT_W = 200;
const BUBBLE_GAP = 8;

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const fitDim = (pref: number, avail: number, floor: number): number =>
  Math.max(Math.min(floor, avail), Math.min(pref, avail));

interface Box { left: number; top: number; right: number; bottom: number; cx: number }

function setupCompactPosition(root: HTMLElement, cluster: HTMLElement, compact: HTMLElement, avatar: HTMLElement, grip: HTMLElement | null): () => void {
  const bubble = root.querySelector('#citizen-bubble') as HTMLElement | null;
  let timer: number | null = null;
  let dragging = false;

  const cancelTransition = (): void => {
    if (timer !== null) { window.clearTimeout(timer); timer = null; }
    if (compact.style.transition) compact.style.transition = '';
    if (bubble?.style.transition) bubble.style.transition = '';
  };
  // Layout geometry (cluster rect + offsetLeft/Top): the avatar's float
  // animation moves its bounding rect, and that must not feed placement math.
  const avatarBox = (): Box => {
    const cr = cluster.getBoundingClientRect();
    const left = cr.left + avatar.offsetLeft;
    const top = cr.top + avatar.offsetTop;
    const right = left + avatar.offsetWidth;
    return { left, top, right, bottom: top + avatar.offsetHeight, cx: (left + right) / 2 };
  };
  const clusterOrigin = (): { left: number; top: number } => {
    const cr = cluster.getBoundingClientRect();
    return { left: cr.left, top: cr.top };
  };
  const isEdgeHidden = (): boolean => cluster.classList.contains('edge-left') || cluster.classList.contains('edge-right')
    || cluster.classList.contains('edge-top') || cluster.classList.contains('edge-bottom');
  const isCompactVisible = (): boolean => !compact.classList.contains('hidden');

  const layout = (opts?: { snap?: boolean; animate?: boolean }): void => {
    if (!isCompactVisible() || isEdgeHidden()) { cancelTransition(); return; }
    const av = avatarBox();
    const cy = (av.top + av.bottom) / 2;
    const midX = window.innerWidth / 2;
    const midY = window.innerHeight / 2;
    let f = clamp01(0.5 + (midY - cy) / BAND_Y); // 0 = above/bottom-anchored, 1 = below/top-anchored
    let h = clamp01(0.5 + (av.cx - midX) / BAND_X); // 1 = dock-right (right half)
    if (opts?.snap) { f = f >= 0.5 ? 1 : 0; h = h >= 0.5 ? 1 : 0; }
    const height = Math.max(compact.offsetHeight, 44);
    const prefW = Math.min(384, window.innerWidth - 130);
    const availL = Math.max(0, window.innerWidth - EDGE - (av.right + GAP));
    const availR = Math.max(0, (av.left - GAP) - EDGE);
    const width = fitDim(prefW, Math.max(availL, availR), Math.min(MIN_COMPACT_W, prefW));
    const top = lerp(av.bottom - height, av.top, f);
    const left = lerp(av.right + GAP, av.left - GAP - width, h);
    const origin = clusterOrigin();
    if (opts?.animate) {
      compact.style.transition = 'left 180ms ease, top 180ms ease, width 180ms ease';
      if (bubble) bubble.style.transition = 'top 180ms ease';
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        compact.style.transition = '';
        if (bubble) bubble.style.transition = '';
      }, 210);
    } else {
      cancelTransition();
    }
    compact.style.left = `${Math.round(left - origin.left)}px`;
    compact.style.top = `${Math.round(top - origin.top)}px`;
    compact.style.width = `${Math.round(width)}px`;
    // The reply preview blends between above the pill (lower half) and below
    // it (upper half) — continuous with the vertical factor, never a jump.
    if (bubble && !bubble.classList.contains('hidden')) {
      const bH = bubble.offsetHeight;
      const bTop = lerp(-BUBBLE_GAP - bH, height + BUBBLE_GAP, f);
      bubble.style.bottom = 'auto';
      bubble.style.top = `${Math.round(bTop)}px`;
    }
  };

  const liveDock = (): void => {
    const side = avatarBox().cx < window.innerWidth / 2 ? 'left' : 'right';
    if (side === 'left') {
      cluster.classList.add('dock-left');
      cluster.classList.remove('dock-right');
    } else {
      cluster.classList.add('dock-right');
      cluster.classList.remove('dock-left');
    }
  };

  const onDown = (): void => { dragging = true; cancelTransition(); };
  const onMove = (): void => {
    if (!dragging || !isCompactVisible() || isEdgeHidden()) return;
    // Runs on the window bubble phase, after the base store's pointermove
    // has moved the cluster for this event.
    liveDock();
    layout();
  };
  const onUp = (): void => {
    if (!dragging) return;
    dragging = false;
    layout({ snap: true, animate: true });
  };
  const onResize = (): void => { layout({ snap: true }); };
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') layout({ snap: true });
  };
  const onMode = (): void => {
    requestAnimationFrame(() => layout({ snap: true }));
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  window.addEventListener('resize', onResize);
  window.addEventListener('keydown', onKey);
  avatar.addEventListener('pointerdown', onDown);
  grip?.addEventListener('pointerdown', onDown);
  avatar.addEventListener('click', onMode);
  root.querySelector('#citizen-bubble-open')?.addEventListener('click', onMode);
  root.querySelector('#citizen-more')?.addEventListener('click', onMode);
  root.querySelector('#citizen-compact-btn')?.addEventListener('click', onMode);
  root.querySelector('#citizen-preview')?.addEventListener('click', onMode);

  // The preview appears/dismisses/resizes after markdown render: keep it
  // positioned without waiting for the next drag.
  const refresh = (): void => layout({ snap: !dragging });
  let ro: ResizeObserver | null = null;
  let mo: MutationObserver | null = null;
  if (bubble && typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(refresh);
    ro.observe(bubble);
  }
  if (bubble && typeof MutationObserver !== 'undefined') {
    mo = new MutationObserver(refresh);
    mo.observe(bubble, { attributes: true, attributeFilter: ['class'] });
  }

  // Edge-hide enter/leave (2026-12-29d): the base store restores a hidden
  // avatar on pointerdown, keyboard click, viewport resize and load (stored
  // presence). Re-fit the compact column as soon as the cluster leaves the
  // edge-hidden state. Only the enter/leave transition is reacted to —
  // dock-left/right flips during a drag must not trigger a snap lay-out.
  let edgeHidden = isEdgeHidden();
  let clusterObs: MutationObserver | null = null;
  if (typeof MutationObserver !== 'undefined') {
    clusterObs = new MutationObserver(() => {
      const hidden = isEdgeHidden();
      if (hidden === edgeHidden) return;
      edgeHidden = hidden;
      layout({ snap: true });
    });
    clusterObs.observe(cluster, { attributes: true, attributeFilter: ['class'] });
  }

  layout({ snap: true });
  const settleTimer = window.setTimeout(() => layout({ snap: true }), 220);

  return () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('keydown', onKey);
    avatar.removeEventListener('pointerdown', onDown);
    grip?.removeEventListener('pointerdown', onDown);
    avatar.removeEventListener('click', onMode);
    root.querySelector('#citizen-bubble-open')?.removeEventListener('click', onMode);
    root.querySelector('#citizen-more')?.removeEventListener('click', onMode);
    root.querySelector('#citizen-compact-btn')?.removeEventListener('click', onMode);
    root.querySelector('#citizen-preview')?.removeEventListener('click', onMode);
    ro?.disconnect();
    mo?.disconnect();
    clusterObs?.disconnect();
    window.clearTimeout(settleTimer);
    cancelTransition();
  };
}

export function createStore(host: ModuleHostApi): ModuleStore {
  const base = createBaseStore(host);
  let cleanupCompact: (() => void) | null = null;
  return {
    async mount(stageEl) {
      const mounted = base.mount(stageEl);
      // base.mount runs setupCitizen synchronously before its first await;
      // attach and place the compact column before waiting on network init
      // so it never renders in the flex position first.
      const cluster = stageEl.querySelector('#citizen-cluster') as HTMLElement | null;
      const compact = stageEl.querySelector('#citizen-compact') as HTMLElement | null;
      const avatar = stageEl.querySelector('#citizen-avatar') as HTMLElement | null;
      if (cluster && compact && avatar) {
        cleanupCompact?.();
        cleanupCompact = setupCompactPosition(
          stageEl,
          cluster,
          compact,
          avatar,
          stageEl.querySelector('#citizen-grip') as HTMLElement | null,
        );
      }
      await mounted;
    },
    unmount() {
      cleanupCompact?.();
      cleanupCompact = null;
      base.unmount();
    },
  };
}
