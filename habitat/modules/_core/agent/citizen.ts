import type { ModuleHostApi } from 'ca:host';

// The floating citizen's behavior (2026-12-29d): split out of store.ts so the
// edge-hide mechanism can be worked on in one place. `store.ts` compiles the
// chat surface and calls `setupCitizen` from here; the only coupling is the
// `CitizenSurface` shape below (the ChatSurface instance structurally
// satisfies it).

interface PaletteCommand {
  name: string;
  args?: string;
  summary: string;
  kind: 'turn' | 'client' | 'server';
}

interface CitizenSurface {
  latestReply: string;
  onSettled: (() => void) | null;
  onBusy: ((busy: boolean) => void) | null;
  catalog: PaletteCommand[];
  sessionId: string | null;
  send(text: string, files?: File[]): Promise<void>;
  handleSlash(raw: string): Promise<boolean>;
}

const COMMAND_KIND_LABEL: Record<PaletteCommand['kind'], string> = {
  turn: 'starts a turn',
  server: 'backend action',
  client: 'window action',
};

/* ============================ the citizen ============================ */

interface Presence {
  v?: number;
  x: number | null; y: number | null;
  dock: 'left' | 'right';
  mode: 'compact' | 'full';
  hiddenEdge: 'left' | 'right' | 'top' | 'bottom' | null;
  height: number;
  width: number;
  hintSeen: boolean;
  previewHidden?: boolean;
}

function loadPresence(): Presence {
  // v2 (visual-parity pass): the rest state is v1's — docked bottom-left
  // in compact mode. A pre-v2 record resets once to those defaults.
  // `width` merged in 2026-12-19 (L1 fork); older records take the default.
  const d: Presence = { v: 2, x: null, y: null, dock: 'left', mode: 'compact', hiddenEdge: null, height: 590, width: 392, hintSeen: false, previewHidden: false };
  try {
    const raw = localStorage.getItem('ca2-agent-presence');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Presence>;
      if (parsed.v === 2) return { ...d, ...parsed };
    }
  } catch { /* fresh state */ }
  return d;
}

function savePresence(p: Presence): void {
  try { localStorage.setItem('ca2-agent-presence', JSON.stringify(p)); } catch { /* private mode */ }
}

/** Slash command palette (0.101.0): a floating list above the composer,
 *  open while the input is a leading '/' with no whitespace. Arrow keys
 *  move, Tab completes the name, Enter on an exact name runs it (Enter on
 *  a partial completes it), Escape or a click elsewhere closes, a click on
 *  a row runs it. The selected row's summary shows as the preview line.
 *  Attached to BOTH composer inputs (routed textarea + citizen pill). One
 *  palette open at a time (module-level closer — the two inputs never
 *  show two lists), and the list clamps to the viewport when the composer
 *  sits low on a short viewport. */
let paletteCloser: (() => void) | null = null;
export function attachCommandPalette(surface: CitizenSurface, input: HTMLInputElement | HTMLTextAreaElement): void {
  let pal: HTMLElement | null = null;
  let matches: PaletteCommand[] = [];
  let index = 0;
  let query = '';

  const close = (): void => { if (pal) { pal.remove(); pal = null; } matches = []; index = 0; query = ''; if (paletteCloser === close) paletteCloser = null; };
  const place = (): void => {
    if (!pal) return;
    const r = input.getBoundingClientRect();
    const vh = window.innerHeight;
    const h = pal.offsetHeight;
    let bottom = vh - r.top + 6;
    if (vh - bottom - h < 8) bottom = Math.max(8, vh - h - 8); // clamp: never clip the top rows
    pal.style.left = `${Math.max(8, r.left)}px`;
    pal.style.width = `${Math.max(300, r.width)}px`;
    pal.style.bottom = `${bottom}px`;
  };
  const draw = (): void => {
    if (!pal) return;
    const sel = matches[index];
    pal.innerHTML = '';
    for (let i = 0; i < matches.length; i++) {
      const c = matches[i];
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `command-row${i === index ? ' is-selected' : ''}`;
      row.dataset.name = c.name;
      const name = document.createElement('span');
      name.className = 'command-name';
      name.textContent = `/${c.name}${c.args ? ` ${c.args}` : ''}`;
      row.appendChild(name);
      row.addEventListener('mousedown', (ev) => { ev.preventDefault(); pick(c); });
      row.addEventListener('mouseenter', () => { if (index !== i) { index = i; draw(); } });
      pal.appendChild(row);
    }
    const prev = document.createElement('div');
    prev.className = 'command-preview';
    prev.textContent = sel ? `${sel.summary} · ${COMMAND_KIND_LABEL[sel.kind]}` : '';
    pal.appendChild(prev);
    place();
  };
  const complete = (c: PaletteCommand): void => {
    input.value = `/${c.name}${c.args ? ' ' : ''}`;
    close();
  };
  const run = (c: PaletteCommand): void => {
    close();
    input.value = '';
    void surface.handleSlash(`/${c.name}`);
  };
  const pick = (c: PaletteCommand): void => {
    // Click = run the command (no core command takes arguments in 0.101.0).
    if (c.args) complete(c); else run(c);
  };
  const open = (): void => {
    const raw = input.value;
    if (!raw.startsWith('/') || /\s/.test(raw)) { close(); return; }
    const q = raw.slice(1).toLowerCase();
    const next = surface.catalog.filter((c) => c.name.startsWith(q));
    if (!next.length) { close(); return; }
    if (q !== query) { query = q; index = 0; }
    matches = next;
    if (index >= matches.length) index = 0;
    if (!pal) { paletteCloser?.(); pal = document.createElement('div'); pal.className = 'command-palette'; document.body.appendChild(pal); paletteCloser = close; }
    draw();
  };
  input.addEventListener('input', open);
  // Runs BEFORE the composer's Enter-to-send handler (attached first, and an
  // exact-name Enter stops propagation).
  input.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (!pal) return;
    if (ev.key === 'ArrowDown') { ev.preventDefault(); index = (index + 1) % matches.length; draw(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); index = (index - 1 + matches.length) % matches.length; draw(); }
    else if (ev.key === 'Tab') { ev.preventDefault(); complete(matches[index]); }
    else if (ev.key === 'Enter' && !ev.shiftKey) {
      const sel = matches[index];
      const typed = input.value.slice(1).toLowerCase();
      if (sel && sel.name === typed && !sel.args) { ev.preventDefault(); ev.stopImmediatePropagation(); run(sel); }
      else if (sel) { ev.preventDefault(); ev.stopImmediatePropagation(); complete(sel); }
    } else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); close(); }
  });
  document.addEventListener('pointerdown', (ev) => {
    if (!pal) return;
    const t = ev.target as Node | null;
    if (t && (t === input || pal.contains(t))) return;
    close();
  });
  window.addEventListener('resize', close);
}

/* The floating presence: avatar, compact mode, edge-hide, free placement.
   v1's onscreen_agent behavior, in the citizen root the host provides.
   Returns a cleanup that removes the listeners on window (Escape, resize). */
export function setupCitizen(host: ModuleHostApi, surface: CitizenSurface, root: HTMLElement, cluster: HTMLElement): () => void {
  const p = loadPresence();
  const avatar = root.querySelector('#citizen-avatar') as HTMLButtonElement;
  const panel = root.querySelector('#citizen-panel') as HTMLElement;
  const compact = root.querySelector('#citizen-compact') as HTMLElement;
  const bubble = root.querySelector('#citizen-bubble') as HTMLElement;
  const bubbleBody = root.querySelector('#citizen-bubble-body') as HTMLElement | null;
  const bubbleOpen = root.querySelector('#citizen-bubble-open') as HTMLElement | null;
  const bubbleDismiss = root.querySelector('#citizen-bubble-dismiss') as HTMLButtonElement | null;
  const previewBtn = root.querySelector('#citizen-preview') as HTMLButtonElement | null;
  const hint = root.querySelector('#citizen-hint') as HTMLElement;
  const pillInput = root.querySelector('#citizen-input') as HTMLInputElement;
  const pillSend = root.querySelector('#citizen-send') as HTMLButtonElement;
  const resize = root.querySelector('#citizen-resize') as HTMLElement;
  const resizeX = root.querySelector('#citizen-resize-x') as HTMLElement | null;

  // Persistent mini-handle shown at the screen edge while the citizen is
  // tucked, so the 34px sliver is never a guessing game. Kept outside the
  // translated cluster so it stays anchored to the edge at full size.
  const edgeHandle = document.createElement('button');
  edgeHandle.type = 'button';
  edgeHandle.id = 'citizen-edge-handle';
  edgeHandle.className = 'citizen-edge-handle hidden';
  edgeHandle.title = 'Show Constellation agent';
  edgeHandle.setAttribute('aria-label', 'Show Constellation agent — click to restore');
  const edgeArrow = document.createElement('span');
  edgeArrow.className = 'citizen-edge-handle-arrow';
  edgeArrow.setAttribute('aria-hidden', 'true');
  const edgeLabel = document.createElement('span');
  edgeLabel.textContent = 'Agent';
  edgeHandle.append(edgeArrow, edgeLabel);
  root.appendChild(edgeHandle);

  // Positioning is AVATAR-anchored (checkpoint fix, 2026-12-17): the cluster
  // box changes width whenever the dock flips or the panel opens, so placing
  // the box by its own corner teleports the avatar by the sibling column's
  // width. Every placement therefore goes through the avatar's box, and a
  // keep-on-screen pass guarantees the whole cluster — panel included —
  // stays inside the viewport from any drop point.
  //
  // The box is LAYOUT geometry (cluster rect + offsetLeft/Top): the avatar's
  // float animation moves its bounding rect by several px, and reading that
  // would let the animation feed size/placement math.
  //
  // The open panel is absolutely positioned inside the cluster (style.css:
  // .citizen-panel { position: absolute }) so the cluster's own box is just
  // the avatar in full mode — panel geometry can never feed back into the
  // avatar anchor.
  const avatarBox = (): { left: number; top: number; right: number; bottom: number; cx: number } => {
    const cr = cluster.getBoundingClientRect();
    const left = cr.left + avatar.offsetLeft;
    const top = cr.top + avatar.offsetTop;
    const right = left + avatar.offsetWidth;
    return { left, top, right, bottom: top + avatar.offsetHeight, cx: (left + right) / 2 };
  };
  // The cluster's own layout origin (unaffected by the avatar's animation).
  const clusterOrigin = (): { left: number; top: number } => {
    const cr = cluster.getBoundingClientRect();
    return { left: cr.left, top: cr.top };
  };
  const placeCluster = (left: number, top: number): void => {
    p.x = Math.round(left); p.y = Math.round(top);
    cluster.style.left = `${p.x}px`;
    cluster.style.top = `${p.y}px`;
    cluster.style.right = 'auto';
    cluster.style.bottom = 'auto';
  };
  const moveAvatarBoxTo = (left: number, top: number): void => {
    const cr = cluster.getBoundingClientRect();
    const av = avatarBox();
    placeCluster(cr.left + (left - av.left), cr.top + (top - av.top));
  };
  // The top collision edge for the OPEN panel is the top bar, not the
  // viewport edge (the bar is fixed at the top, 38px tall, and the
  // citizen layer sits above it). The height grip hangs 8px above the
  // panel (below it when flipped), so panel top = bar bottom + 8 puts the
  // grip right against the bar. In compact mode the old 8px viewport inset
  // stays, because edge-top hide tucks the cluster to the viewport top.
  const topLimit = (): number => {
    if (p.mode !== 'full') return 8;
    const bottom = host.shell.chrome().top;
    return Math.max(8, Math.round(bottom) + 8);
  };
  // Dock-aware bottom edge (0.109.0): keep the panel/citizen clear of the
  // Dock's reported chrome inset rather than treating the viewport bottom
  // as free space.
  const bottomEdge = (): number => Math.max(8, window.innerHeight - EDGE - host.shell.chrome().bottom);
  // Flipped orientation (v1's invert): the panel hangs DOWN from the
  // avatar's top edge while the avatar is in the upper half of the
  // viewport. `flipped` mirrors the .flip-y classes on the cluster
  // (top-aligned items) and the panel (column-reverse: composer top,
  // thread below, head bottom, grip on the bottom edge).
  let flipped = false;
  const setFlip = (want: boolean): void => {
    if (want === flipped) return;
    flipped = want;
    cluster.classList.toggle('flip-y', flipped);
    panel.classList.toggle('flip-y', flipped);
  };

  /* ---------------- panel geometry (continuous dynamic fit) ----------------
     The panel box is a pure function of the avatar's position:
       - vertical: f = 0 normal (panel bottom-aligned to the avatar's bottom,
         top capped by the top bar) … f = 1 flipped (panel top-aligned to
         the avatar's top, bottom capped by the viewport bottom). f blends
         linearly across a band centred on the viewport midline, so the panel
         SLIDES to the inverted side while dragging instead of snapping.
       - horizontal: h = 0 dock-left (panel right of the avatar, right edge
         capped by the viewport) … h = 1 dock-right (panel left of the
         avatar, left edge capped). Same band around the horizontal midline.
     The SIZE does not blend: it is the preferred size capped by the LARGER
     of the two orientations' availabilities (fitDim(pref, max(availN,
     availF))), so it has no dip through the band; only the anchor edge
     blends (top: avatar.bottom−h → avatar.top; left: avatar.right+gap →
     avatar.left−gap−w). Both endpoint boxes are inside the viewport, and
     the box at blend t is the linear interpolation of the two positions
     with a common size — so every intermediate box stays inside the
     viewport by construction (verified over an avatar-position grid).
     During a drag layoutPanel() is called on every pointermove with
     snap=false (direct, no CSS transition — the pointer IS the clock). On
     drop (and on window resize) snap=true collapses any residual blend to
     the nearest orientation, animated with a short transition. */
  const GAP = 10;      // .citizen-cluster gap
  const EDGE = 8;      // viewport margin
  const MIN_H = 240;
  const MIN_W = 280;
  const BAND_Y = 160;  // vertical blend band around the midline (px)
  const BAND_X = 160;  // horizontal blend band around the midline (px)
  const EDGE_SNAP = 24;      // pointer distance from a screen edge that arms edge-hide
  const FLICK_DIST = 64;     // a quick outward flick can hide from within this distance
  const FLICK_VELOCITY = 0.7; // px/ms outward flick required (within FLICK_DIST)
  const INTENT_CLASSES = ['edge-intent-left', 'edge-intent-right', 'edge-intent-top', 'edge-intent-bottom'];
  const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
  // preferred size, floored, but never beyond the available space
  const fitDim = (pref: number, avail: number, floor: number): number =>
    Math.max(Math.min(floor, avail), Math.min(pref, avail));

  interface PanelGeom { left: number; top: number; width: number; height: number; f: number; h: number }
  const computeGeom = (snap: boolean): PanelGeom => {
    const av = avatarBox();
    const cx = (av.left + av.right) / 2;
    const cy = (av.top + av.bottom) / 2;
    const midX = window.innerWidth / 2;
    const midY = window.innerHeight / 2;
    let f = clamp01(0.5 + (midY - cy) / BAND_Y); // 1 = flipped (top half)
    let h = clamp01(0.5 + (cx - midX) / BAND_X); // 1 = dock-right (right half)
    if (snap) { f = f >= 0.5 ? 1 : 0; h = h >= 0.5 ? 1 : 0; }
    // vertical: size from the larger availability (no dip through the band),
    // the anchor edge blends from the avatar's bottom (normal) to its top
    // (flipped).
    const availN = Math.max(0, av.bottom - topLimit());
    const availF = Math.max(0, bottomEdge() - av.top);
    const height = fitDim(p.height, Math.max(availN, availF), MIN_H);
    const top = lerp(av.bottom - height, av.top, f);
    // horizontal: size from the larger availability, the anchor side blends
    // from the avatar's right (dock-left) to its left (dock-right).
    const availL = Math.max(0, window.innerWidth - EDGE - (av.right + GAP));
    const availR = Math.max(0, (av.left - GAP) - EDGE);
    const width = fitDim(p.width, Math.max(availL, availR), MIN_W);
    const left = lerp(av.right + GAP, av.left - GAP - width, h);
    return { left, top, width, height, f, h };
  };

  let panelTransitionTimer: number | null = null;
  const cancelPanelTransition = (): void => {
    if (panelTransitionTimer !== null) { window.clearTimeout(panelTransitionTimer); panelTransitionTimer = null; }
    if (panel.style.transition) panel.style.transition = '';
  };
  /** Place the open panel from the avatar's current box.
   *  snap: collapse the midline blend to the nearest orientation (rest/drop).
   *  animate: let CSS transition the box to the snapped values (used on drop). */
  const layoutPanel = (opts?: { snap?: boolean; animate?: boolean }): void => {
    if (p.mode !== 'full' || p.hiddenEdge) {
      cancelPanelTransition();
      setFlip(false);
      return;
    }
    const g = computeGeom(!!opts?.snap);
    setFlip(g.f >= 0.5);
    // Panel coordinates are relative to the cluster (its offsetParent is the
    // fixed full-viewport citizen root). clusterOrigin() is the cluster's
    // layout origin — the avatar's float animation cannot leak in.
    const origin = clusterOrigin();
    const left = Math.round(g.left - origin.left);
    const top = Math.round(g.top - origin.top);
    const width = Math.round(g.width);
    const height = Math.round(g.height);
    if (opts?.animate) {
      panel.style.transition = 'left 180ms ease, top 180ms ease, width 180ms ease, height 180ms ease';
      if (panelTransitionTimer !== null) window.clearTimeout(panelTransitionTimer);
      panelTransitionTimer = window.setTimeout(() => {
        panelTransitionTimer = null;
        panel.style.transition = '';
      }, 210);
    } else {
      cancelPanelTransition();
    }
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    panel.style.width = `${width}px`;
    panel.style.height = `${height}px`;
  };

  const keepOnScreen = (): void => {
    if (p.hiddenEdge) return;
    // Default (never-dragged) placement is CSS-anchored; still clamp its
    // rendered box against the same chrome insets so the Dock cannot cover
    // the compact bar, and promote it to explicit coordinates when it moves.
    if (p.x === null || p.y === null) {
      const cr = cluster.getBoundingClientRect();
      let dx = 0; let dy = 0;
      if (cr.bottom > bottomEdge()) dy = bottomEdge() - cr.bottom;
      if (cr.top + dy < topLimit()) dy = topLimit() - cr.top;
      if (cr.right > window.innerWidth - EDGE) dx = (window.innerWidth - EDGE) - cr.right;
      if (cr.left + dx < EDGE) dx = EDGE - cr.left;
      if (dx !== 0 || dy !== 0) placeCluster(cr.left + dx, cr.top + dy);
      return;
    }
    const cr = cluster.getBoundingClientRect();
    const minTop = topLimit();
    let dx = 0; let dy = 0;
    if (cr.bottom > bottomEdge()) dy = bottomEdge() - cr.bottom;
    if (cr.top + dy < minTop) dy = minTop - cr.top;
    if (cr.right > window.innerWidth - EDGE) dx = (window.innerWidth - EDGE) - cr.right;
    if (cr.left + dx < EDGE) dx = EDGE - cr.left;
    if (dx !== 0 || dy !== 0) placeCluster(cr.left + dx, cr.top + dy);
  };

  type EdgeSide = 'left' | 'right' | 'top' | 'bottom';
  // Nearest screen edge within `pad` px of the pointer (corners pick the
  // closest; ties resolve left/right/top before bottom).
  const edgeAtPoint = (x: number, y: number, pad: number): EdgeSide | null => {
    let best: EdgeSide | null = null;
    let bestD = pad;
    const dists: [EdgeSide, number][] = [
      ['left', x], ['right', window.innerWidth - x],
      ['top', y], ['bottom', window.innerHeight - y],
    ];
    for (const [side, dist] of dists) {
      if (dist <= pad && (best === null || dist < bestD)) { best = side; bestD = dist; }
    }
    return best;
  };
  // Tuck the cluster FLUSH against its edge while hidden: the visible sliver
  // is exactly the CSS 34px (the in-drag EDGE margin no longer stacks on top
  // of it), and a viewport resize re-flushes the sliver to the new edge.
  const flushToEdge = (): void => {
    const side = p.hiddenEdge;
    if (!side) return;
    const w = cluster.offsetWidth;
    const h = cluster.offsetHeight;
    const x = p.x ?? cluster.offsetLeft;
    const y = p.y ?? cluster.offsetTop;
    if (side === 'left') placeCluster(0, y);
    else if (side === 'right') placeCluster(window.innerWidth - w, y);
    // Top tuck starts at the menu bar's bottom edge: the 34px sliver stays
    // visible just under the bar instead of overlapping the menu bar.
    else if (side === 'top') placeCluster(x, Math.round(host.shell.chrome().top));
    else placeCluster(x, window.innerHeight - h);
  };
  // Live drag-to-edge feedback: a thin accent strip on the target screen edge
  // plus a glow on the avatar while the compact pointer is in the snap zone.
  let intentSide: EdgeSide | null = null;
  const setEdgeIntent = (side: EdgeSide | null): void => {
    if (side === intentSide) return;
    intentSide = side;
    cluster.classList.remove(...INTENT_CLASSES);
    cluster.classList.toggle('edge-intent', !!side);
    if (side) cluster.classList.add(`edge-intent-${side}`);
  };

  const apply = (opts?: { animatePanel?: boolean }): void => {
    if (p.x !== null && p.y !== null) {
      cluster.style.left = `${p.x}px`;
      cluster.style.top = `${p.y}px`;
      cluster.style.right = 'auto';
      cluster.style.bottom = 'auto';
    }
    cluster.classList.toggle('dock-left', p.dock === 'left');
    cluster.classList.toggle('dock-right', p.dock === 'right');
    panel.classList.toggle('hidden', p.mode !== 'full' || !!p.hiddenEdge);
    compact.classList.toggle('hidden', p.mode !== 'compact' || !!p.hiddenEdge);
    cluster.classList.remove('edge-left', 'edge-right', 'edge-top', 'edge-bottom');
    root.classList.remove('edge-left', 'edge-right', 'edge-top', 'edge-bottom');
    setEdgeIntent(null);
    root.style.setProperty('--citizen-bar-bottom', `${Math.round(host.shell.chrome().top)}px`);
    if (p.hiddenEdge) {
      cluster.classList.add(`edge-${p.hiddenEdge}`);
      root.classList.add(`edge-${p.hiddenEdge}`);
    }
    edgeHandle.classList.toggle('hidden', !p.hiddenEdge);
    if (!p.hiddenEdge) cluster.classList.remove('is-peeking');
    avatar.classList.toggle('is-hidden-edge', !!p.hiddenEdge);
    if (p.hiddenEdge) flushToEdge(); else keepOnScreen();
    // The open panel fits the space its anchor leaves (up to the user's
    // preferred size); compact mode keeps the pill's own CSS sizing.
    layoutPanel({ snap: true, animate: !!opts?.animatePanel });
    savePresence(p);
  };

  // The compact reply preview (redesigned 2026-12-27b): a dark glass card in
  // the citizen's own language. The reply renders through THE markdown
  // renderer (host.markdown.render — the one path for model text), clamped
  // with a soft fade when there is more; the header's dismiss hides it until
  // the next settled reply OR until the restore button brings it back; a
  // running turn hides the stale card.
  let bubbleFor = surface.latestReply.trim();
  let bubbleDismissed = !!p.previewHidden;
  let bubbleShown = false;
  let bubbleBusy = false;
  // When a reply exists but the card is hidden (the user dismissed it), the
  // compact pill carries a restore button (#citizen-preview) so dismissing
  // is never a dead end. Hidden while a turn is running (the reply is about
  // to be replaced), in full mode, and while the cluster is edge-hidden.
  const syncPreviewBtn = (): void => {
    if (!previewBtn) return;
    const hasReply = !!surface.latestReply.trim();
    const showBtn = p.mode === 'compact' && !p.hiddenEdge && hasReply && !bubbleBusy
      && bubble.classList.contains('hidden');
    previewBtn.classList.toggle('hidden', !showBtn);
  };
  const updateBubble = (): void => {
    const text = surface.latestReply.trim();
    if (text !== bubbleFor) {
      bubbleFor = text;
      bubbleDismissed = false;
      if (p.previewHidden) { p.previewHidden = false; savePresence(p); }
    }
    const show = p.mode === 'compact' && !p.hiddenEdge && !!text && !bubbleDismissed;
    bubble.classList.toggle('hidden', !show);
    if (show !== bubbleShown) {
      bubbleShown = show;
      if (show) {
        // The card itself is an invitation to open the chat: the first-run
        // hint would only sit on top of its footer.
        hint.classList.add('hidden');
        // The card makes the compact column taller. A dragged cluster is
        // top-anchored, so clamp it back inside the viewport.
        if (p.x !== null && p.y !== null) { keepOnScreen(); savePresence(p); }
      }
    }
    syncPreviewBtn();
    if (!show || !bubbleBody) return;
    bubbleBody.replaceChildren(host.markdown.render(text));
    bubbleBody.classList.remove('is-clamped');
    requestAnimationFrame(() => {
      if (!bubbleBody.isConnected) return;
      bubbleBody.classList.toggle('is-clamped', bubbleBody.scrollHeight > bubbleBody.clientHeight + 2);
    });
  };
  surface.onSettled = updateBubble;

  const setMode = (mode: 'compact' | 'full'): void => {
    // Opening/closing the panel changes the cluster's width; re-anchor the
    // avatar to the exact spot it occupied so the toggle never moves it.
    const before = avatarBox();
    p.mode = mode;
    apply();
    updateBubble();
    if (p.x !== null && !p.hiddenEdge) {
      moveAvatarBoxTo(before.left, before.top);
      keepOnScreen();
      layoutPanel({ snap: true });
      savePresence(p);
    }
    if (mode === 'full') {
      // Opening the conversation should put the caret in the composer.
      const field = root.querySelector('#agent-input') as HTMLTextAreaElement | null;
      field?.focus({ preventScroll: true });
    }
  };

  let restoredFromHiddenByPointer = false;
  avatar.addEventListener('click', () => {
    if (restoredFromHiddenByPointer) { restoredFromHiddenByPointer = false; return; }
    if (suppressClick) return;
    p.hintSeen = true;
    hint.classList.add('hidden');
    if (p.hiddenEdge) { p.hiddenEdge = null; apply(); return; }
    setMode(p.mode === 'compact' ? 'full' : 'compact');
  });
  edgeHandle.addEventListener('click', () => {
    p.hiddenEdge = null;
    p.hintSeen = true;
    hint.classList.add('hidden');
    apply();
    updateBubble();
    avatar.focus({ preventScroll: true });
  });
  bubbleOpen?.addEventListener('click', (ev) => {
    // Links are read in the panel, not the preview: swat the anchor and
    // open the full conversation instead.
    if ((ev.target as HTMLElement | null)?.closest('a')) ev.preventDefault();
    setMode('full');
  });
  bubbleOpen?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); setMode('full'); }
  });
  bubbleDismiss?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    bubbleDismissed = true;
    p.previewHidden = true;
    savePresence(p);
    bubble.classList.add('hidden');
    bubbleShown = false;
    syncPreviewBtn();
  });
  previewBtn?.addEventListener('click', () => {
    bubbleDismissed = false;
    p.previewHidden = false;
    savePresence(p);
    updateBubble();
    syncPreviewBtn();
  });
  root.querySelector('#citizen-compact-btn')?.addEventListener('click', () => setMode('compact'));

  const statusEls = [root.querySelector('#citizen-status'), root.querySelector('#citizen-head-status')]
    .filter((n): n is HTMLElement => !!n);
  const setStatus = (working: boolean): void => {
    for (const s of statusEls) s.textContent = s.id === 'citizen-status' ? (working ? 'Working…' : 'Ready.') : (working ? 'Working…' : 'Ready');
  };
  // Status follows the REAL send state (a previous listener set Working… on
  // every #agent-send click, so an empty send left it stuck on Working…).
  // A running turn also hides the stale reply preview: the answer is being
  // replaced, so the old card must not linger over the composer.
  surface.onBusy = (working: boolean): void => {
    setStatus(working);
    bubbleBusy = working;
    if (working) {
      bubbleDismissed = true;
      bubbleShown = false;
      bubble.classList.add('hidden');
    }
    syncPreviewBtn();
  };
  const settledBefore = surface.onSettled;
  surface.onSettled = (): void => {
    setStatus(false);
    bubbleBusy = false;
    bubbleDismissed = false; // a fresh reply earns a fresh card
    if (p.previewHidden) { p.previewHidden = false; savePresence(p); }
    settledBefore?.();
  };

  // Slash commands (0.101.0): the citizen pill gets the same palette as
  // the routed composer; its key listener attaches before the Enter
  // listener below so Enter accepts a palette row.
  attachCommandPalette(surface, pillInput);
  const pillGo = (): void => {
    const text = pillInput.value.trim();
    if (!text) return;
    pillInput.value = '';
    void surface.send(text);
  };
  pillSend.addEventListener('click', pillGo);
  pillInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') pillGo(); });
  root.querySelector('#citizen-more')?.addEventListener('click', () => setMode('full'));
  root.querySelector('#citizen-beside')?.addEventListener('click', () => { void host.shell.openApp(host.moduleId, { mode: 'beside' }); });
  const openFullAgent = (): void => {
    const sid = surface.sessionId;
    host.navigate(`#/m/_core/agent${sid ? `?s=${encodeURIComponent(sid)}` : ''}`);
  };
  root.querySelector('#citizen-expand')?.addEventListener('click', openFullAgent);
  root.querySelector('#citizen-head-open')?.addEventListener('click', openFullAgent);

  // Escape closes the full panel back to the compact bar.
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape' && p.mode === 'full') {
      ev.preventDefault();
      setMode('compact');
      avatar.focus({ preventScroll: true });
    }
  };
  window.addEventListener('keydown', onKey);
  const onWinResize = (): void => { apply(); };
  window.addEventListener('resize', onWinResize);

  // Wheel over the avatar scrolls the thread (v1's forwarding).
  avatar.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const scroller = root.querySelector('#agent-scroll');
    if (scroller) scroller.scrollTop += ev.deltaY;
  }, { passive: false });

  // Drag: the grab point stays under the pointer. The avatar/grip use the
  // avatar-box form; the panel head is a plain grab (the panel is the
  // obvious handle once it is open, and it is wider than the avatar).
  // Dock follows the avatar's side, and edge-hide engages only from COMPACT
  // mode with the pointer at the edge — an open panel is never swallowed by
  // a drag (checkpoint fix, 2026-12-17).
  let suppressClick = false;
  const startDrag = (ev: PointerEvent, anchor: 'avatar' | 'grab'): void => {
    const handle = ev.currentTarget as HTMLElement;
    const wasHidden = !!p.hiddenEdge;
    // Pressing a hidden edge's sliver restores it immediately — the
    // restore never waits on a clean click landing (0.44.2). The click
    // that follows this press is swallowed below: restore is not "open chat".
    // Do not force the reply preview open on a restore-drag; it stays as
    // the user left it.
    if (wasHidden) {
      p.hiddenEdge = null;
      apply();
      suppressClick = true;
      restoredFromHiddenByPointer = true;
    }
    cancelPanelTransition();
    const av = avatarBox();
    const cr = cluster.getBoundingClientRect();
    const startX = ev.clientX; const startY = ev.clientY;
    const grabDX = startX - av.left; const grabDY = startY - av.top;
    const boxDX = startX - cr.left; const boxDY = startY - cr.top;
    let moved = false;
    let lastX = startX; let lastY = startY; let lastT = performance.now();
    let velX = 0; let velY = 0;
    try { handle.setPointerCapture(ev.pointerId); } catch { /* not capturable */ }
    const onMove = (mv: PointerEvent): void => {
      if (!moved && Math.hypot(mv.clientX - startX, mv.clientY - startY) < 5) return;
      moved = true;
      suppressClick = true;
      p.hiddenEdge = null;
      const now = performance.now();
      const dt = now - lastT;
      if (dt > 0) { velX = (mv.clientX - lastX) / dt; velY = (mv.clientY - lastY) / dt; }
      lastX = mv.clientX; lastY = mv.clientY; lastT = now;
      if (p.mode === 'compact') setEdgeIntent(edgeAtPoint(mv.clientX, mv.clientY, EDGE_SNAP));
      else setEdgeIntent(null);
      if (anchor === 'avatar') {
        moveAvatarBoxTo(mv.clientX - grabDX, mv.clientY - grabDY);
        keepOnScreen();
        if (p.mode === 'full') {
          // Live dock class (avatar mirror / resize grip side). The panel's
          // horizontal position itself is blended by computeGeom — the
          // cluster box is only the avatar, so flipping the class no longer
          // moves the avatar.
          const side = avatarBox().cx < window.innerWidth / 2 ? 'left' : 'right';
          if (side !== p.dock) {
            p.dock = side;
            cluster.classList.toggle('dock-left', p.dock === 'left');
            cluster.classList.toggle('dock-right', p.dock === 'right');
          }
          // Dynamic fit: direct, every frame — no CSS transition during the
          // drag, so the panel tracks the pointer tightly and never lags or
          // blurs past the borders.
          layoutPanel();
        }
      } else {
        placeCluster(mv.clientX - boxDX, mv.clientY - boxDY);
        keepOnScreen();
      }
      savePresence(p);
    };
    const finish = (): void => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onCancel);
      setEdgeIntent(null);
    };
    function onCancel(): void {
      finish();
      if (wasHidden || moved) window.setTimeout(() => { suppressClick = false; }, moved ? 300 : 50);
      apply({ animatePanel: true });
    }
    function onUp(up: PointerEvent): void {
      finish();
      if (!moved) {
        // A sliver press restored the avatar; swallow the click that follows
        // (release suppressClick after the click has had its chance).
        if (wasHidden) window.setTimeout(() => { suppressClick = false; }, 50);
        return;
      }
      // A drag is not a click: keep the suppress window long enough for
      // delayed pointer-up clicks (touch) so repositioning never toggles
      // the composer open.
      window.setTimeout(() => { suppressClick = false; }, 300);
      p.dock = avatarBox().cx < window.innerWidth / 2 ? 'left' : 'right';
      p.hiddenEdge = null;
      if (p.mode === 'compact') {
        // Edge intent is read from the POINTER, not the avatar's rect:
        // the on-screen clamp holds the cluster inside the viewport
        // during the drag, so the avatar itself may never reach the
        // edge (its sibling column leads on the dock side) — the
        // pointer is what the user actually put at the edge (0.44.3).
        // All four edges arm inside EDGE_SNAP; a quick outward flick can
        // arm one from within FLICK_DIST (2026-12-29d).
        let side = edgeAtPoint(up.clientX, up.clientY, EDGE_SNAP);
        if (!side && performance.now() - lastT < 100) {
          if (velX <= -FLICK_VELOCITY && up.clientX <= FLICK_DIST) side = 'left';
          else if (velX >= FLICK_VELOCITY && window.innerWidth - up.clientX <= FLICK_DIST) side = 'right';
          else if (velY <= -FLICK_VELOCITY && up.clientY <= FLICK_DIST) side = 'top';
          else if (velY >= FLICK_VELOCITY && window.innerHeight - up.clientY <= FLICK_DIST) side = 'bottom';
        }
        p.hiddenEdge = side;
      }
      // Settle: collapse any midline blend to the nearest orientation with
      // a short transition (only visible if the avatar was dropped inside a
      // blend band).
      apply({ animatePanel: true });
    }
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onCancel);
  };
  avatar.addEventListener('pointerdown', (ev) => startDrag(ev, 'avatar'));
  (root.querySelector('#citizen-grip') as HTMLElement | null)?.addEventListener('pointerdown', (ev) => startDrag(ev, 'avatar'));

  // Drag the full panel by its head too. Buttons in the head keep their
  // own clicks (they are not drag handles). The head grab moves the
  // panel rigidly (the pointer stays on the head); no dynamic fit.
  const panelHead = root.querySelector('.citizen-panel-head') as HTMLElement | null;
  if (panelHead) {
    panelHead.addEventListener('pointerdown', (ev) => {
      const t = ev.target as HTMLElement | null;
      if (t?.closest('button, a, input, textarea, select')) return;
      startDrag(ev, 'grab');
    });
  }

  // Peek: approaching a hidden edge's sliver offers the agent back.
  cluster.addEventListener('pointerenter', () => cluster.classList.add('is-peeking'));
  cluster.addEventListener('pointerleave', () => cluster.classList.remove('is-peeking'));
  // Keyboard focus peeks too: Tab to the hidden avatar slides it in; Enter
  // then restores it (the click handler's hidden-edge branch).
  const peekOnFocus = (): void => { if (p.hiddenEdge) cluster.classList.add('is-peeking'); };
  const peekOffFocus = (): void => { cluster.classList.remove('is-peeking'); };
  avatar.addEventListener('focus', peekOnFocus);
  avatar.addEventListener('blur', peekOffFocus);

  // The resize grips: the panel's height and width are the user's (persisted
  // preferred size). The height grip rides the FREE edge — the TOP in the
  // normal orientation (drag UP to grow, the bottom stays anchored), the
  // BOTTOM when flipped (drag DOWN to grow, the top stays anchored). The
  // cap is the space available to that edge (top bar / viewport bottom). The
  // drag starts from the RENDERED size (dynamic fit may have shrunk it).
  // Geometry is absolute, so after changing the preferred size the box is
  // re-laid out from the avatar (the avatar itself does not move).
  resize.addEventListener('pointerdown', (ev) => {
    cancelPanelTransition();
    const before = avatarBox();
    const anchorBottom = cluster.getBoundingClientRect().bottom;
    const startY = ev.clientY; const startH = panel.offsetHeight;
    const dir = flipped ? 1 : -1;
    const availH = flipped
      ? Math.max(240, Math.floor(window.innerHeight - EDGE - before.top))
      : Math.max(240, Math.floor(anchorBottom - topLimit()));
    resize.setPointerCapture(ev.pointerId);
    const onMove = (mv: PointerEvent): void => {
      p.height = Math.min(Math.max(startH + dir * (mv.clientY - startY), 240), availH);
      layoutPanel({ snap: true });
    };
    const onUp = (): void => {
      resize.removeEventListener('pointermove', onMove);
      resize.removeEventListener('pointerup', onUp);
      savePresence(p);
    };
    resize.addEventListener('pointermove', onMove);
    resize.addEventListener('pointerup', onUp);
  });
  resizeX?.addEventListener('pointerdown', (ev) => {
    cancelPanelTransition();
    const before = avatarBox();
    const startX = ev.clientX; const startW = panel.offsetWidth;
    const dir = p.dock === 'left' ? 1 : -1; // the panel's outer edge grows away from the avatar
    const availW = Math.floor(p.dock === 'left'
      ? window.innerWidth - EDGE - (before.right + GAP)
      : (before.left - GAP) - EDGE);
    const maxW = Math.max(MIN_W, availW);
    resizeX.setPointerCapture(ev.pointerId);
    const onMove = (mv: PointerEvent): void => {
      p.width = Math.min(Math.max(startW + dir * (mv.clientX - startX), MIN_W), maxW);
      layoutPanel({ snap: true });
    };
    const onUp = (): void => {
      resizeX.removeEventListener('pointermove', onMove);
      resizeX.removeEventListener('pointerup', onUp);
      savePresence(p);
    };
    resizeX.addEventListener('pointermove', onMove);
    resizeX.addEventListener('pointerup', onUp);
  });

  // Keyboard resize: the grips are real buttons, so Up/Down and Left/Right
  // resize the panel without a pointer, clamped to the same edges as drag.
  const maxPanelHeight = (): number => {
    const before = avatarBox();
    return flipped
      ? Math.max(MIN_H, Math.floor(window.innerHeight - EDGE - before.top))
      : Math.max(MIN_H, Math.floor(cluster.getBoundingClientRect().bottom - topLimit()));
  };
  const maxPanelWidth = (): number => {
    const before = avatarBox();
    const avail = p.dock === 'left'
      ? window.innerWidth - EDGE - (before.right + GAP)
      : (before.left - GAP) - EDGE;
    return Math.max(MIN_W, Math.floor(avail));
  };
  const resizeHeightBy = (delta: number): void => {
    cancelPanelTransition();
    p.height = Math.min(Math.max(panel.offsetHeight + delta, MIN_H), maxPanelHeight());
    layoutPanel({ snap: true });
    savePresence(p);
  };
  const resizeWidthBy = (delta: number): void => {
    cancelPanelTransition();
    p.width = Math.min(Math.max(panel.offsetWidth + delta, MIN_W), maxPanelWidth());
    layoutPanel({ snap: true });
    savePresence(p);
  };
  resize.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
    ev.preventDefault();
    ev.stopPropagation();
    resizeHeightBy(ev.key === 'ArrowUp' ? 24 : -24);
  });
  resizeX?.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    ev.stopPropagation();
    resizeWidthBy(ev.key === 'ArrowRight' ? 24 : -24);
  });

  // Suppress the citizen while a modal/popover is open (dialogs, About,
  // dock More applications/search, menubar menus, Spaces overview). It
  // stays underneath modal backdrops instead of covering their text.
  const MODAL_SELECTOR = [
    '.spaces-dialog-back',
    '.files-dialog-back:not([hidden])',
    '.topbar-about-overlay',
    '.host-confirm-overlay',
    '.module-overlay',
    '.os-dock-more-panel:not([hidden])',
    '.os-dock-customize-panel:not([hidden])',
    '.os-dock-results:not([hidden])',
    '.topbar-dropdown:not([hidden])',
    '.spaces-overview:not([hidden])',
    'dialog[open]',
  ].join(',');
  let modalOpen = false;
  let modalTimer: number | null = null;
  const syncSuppressed = (): void => {
    const open = !!document.querySelector(MODAL_SELECTOR);
    if (open === modalOpen) return;
    modalOpen = open;
    root.classList.toggle('is-citizen-suppressed', open);
  };
  // setTimeout (not rAF): rAF pauses entirely when the tab is occluded or
  // backgrounded, which would leave the citizen un-suppressed under a
  // dialog opened programmatically or from another surface.
  const scheduleSuppressed = (): void => {
    if (modalTimer !== null) return;
    modalTimer = window.setTimeout(() => { modalTimer = null; syncSuppressed(); }, 0);
  };
  const modalObserver = new MutationObserver((records) => {
    if (records.every((r) => root.contains(r.target))) return;
    scheduleSuppressed();
  });
  modalObserver.observe(document.body, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ['hidden', 'class', 'style', 'aria-hidden'],
  });
  document.addEventListener('pointerdown', scheduleSuppressed, true);
  document.addEventListener('keydown', scheduleSuppressed, true);

  // The full Agent app already owns a composer: hide the floating citizen
  // there and collapse it so returning to the Desktop never re-opens a
  // duplicate panel over content.
  const isAgentRoute = (): boolean => /^#\/m\/_core\/agent(?:\?|$)/.test(location.hash);
  let onAgentRoute = isAgentRoute();
  const syncRoute = (): void => {
    const next = isAgentRoute();
    if (next !== onAgentRoute) {
      onAgentRoute = next;
      root.classList.toggle('is-citizen-agent-route', next);
    }
    // Entering any module app (or the full Agent app, which has its own
    // composer) collapses a full floating panel while navigating.
    const onModule = /^#\/m\//.test(location.hash);
    if (onModule && p.mode === 'full') {
      p.mode = 'compact';
      apply();
      updateBubble();
    }
  };
  root.classList.toggle('is-citizen-agent-route', onAgentRoute);
  if (onAgentRoute && p.mode === 'full') p.mode = 'compact';
  window.addEventListener('hashchange', syncRoute);

  apply();
  syncSuppressed();
  updateBubble();
  let hintTimer: number | null = null;
  if (!p.hintSeen && bubble.classList.contains('hidden')) {
    hint.classList.remove('hidden');
    hintTimer = window.setTimeout(() => hint.classList.add('hidden'), 6000);
  }
  return () => {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onWinResize);
    window.removeEventListener('hashchange', syncRoute);
    document.removeEventListener('pointerdown', scheduleSuppressed, true);
    document.removeEventListener('keydown', scheduleSuppressed, true);
    modalObserver.disconnect();
    if (modalTimer !== null) window.clearTimeout(modalTimer);
    avatar.removeEventListener('focus', peekOnFocus);
    avatar.removeEventListener('blur', peekOffFocus);
    edgeHandle.remove();
    root.classList.remove('is-citizen-suppressed', 'is-citizen-agent-route',
      'edge-left', 'edge-right', 'edge-top', 'edge-bottom');
    if (hintTimer !== null) window.clearTimeout(hintTimer);
    cancelPanelTransition();
  };
}
