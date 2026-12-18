// CA 2.0 window — the thin shell. Sign-in, the floating frame, and the
// module host's stage; every surface the user touches is a module.
import { getToken, setToken, getHealth, setBuildVersion, listSessions, setup, login, getModules, listHolds } from './api.js';
import { WindowHost, showToast } from './host.js';

const app = document.getElementById('app') as HTMLDivElement;

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function icon(name: string): HTMLElement {
  const i = document.createElement('x-icon');
  i.textContent = name;
  return i;
}

/* ---------------- sign-in (Step 1) ---------------- */

async function renderSignIn(): Promise<void> {
  app.innerHTML = '';
  const health = await getHealth().catch(() => null);
  const configured = health?.authConfigured ?? true;
  const box = el('div', 'signin');
  box.appendChild(el('h1', '', 'Constellation Agent'));
  box.appendChild(el('p', '', configured ? 'Sign in to your agent.' : 'First run — create the admin password.'));
  const form = document.createElement('form');
  const pw = document.createElement('input');
  pw.type = 'password';
  pw.placeholder = 'Admin password';
  pw.autocomplete = configured ? 'current-password' : 'new-password';
  const btn = el('button', 'primary', configured ? 'Sign in' : 'Set password') as HTMLButtonElement;
  btn.type = 'submit';
  const err = el('div', 'err');
  form.append(pw, btn, err);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    try {
      if (configured) await login(pw.value);
      else await setup(pw.value);
      await renderShell();
    } catch {
      err.textContent = 'That did not work — check the password and try again.';
    }
  });
  box.appendChild(form);
  app.appendChild(box);
  pw.focus();
}

/* ---------------- scroll memory (v1 router contract) ----------------
   The document scrolls beneath the floating bar; each route's position
   is kept in sessionStorage and restored on return. */

const SCROLL_KEY = 'ca2-scroll-positions';

function saveScroll(routeKey: string): void {
  try {
    const map = JSON.parse(sessionStorage.getItem(SCROLL_KEY) ?? '{}') as Record<string, number>;
    map[routeKey] = window.scrollY;
    sessionStorage.setItem(SCROLL_KEY, JSON.stringify(map));
  } catch { /* private mode — scroll memory is a nicety */ }
}

function restoreScroll(routeKey: string): void {
  try {
    const map = JSON.parse(sessionStorage.getItem(SCROLL_KEY) ?? '{}') as Record<string, number>;
    const y = map[routeKey];
    if (typeof y === 'number') requestAnimationFrame(() => window.scrollTo(0, y));
  } catch { /* as above */ }
}

/* ---------------- shooting-star trails (v1 backdrop, animated) ------- */

let trailsStarted = false;
function startTrails(): void {
  if (trailsStarted) return;
  trailsStarted = true;
  const layer = document.querySelector('.space-backdrop-trails');
  if (!layer) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) return;
  const spawn = (): void => {
    if (!document.hidden) {
      const t = document.createElement('div');
      t.className = 'space-backdrop-trail';
      t.style.top = `${Math.random() * 55}%`;
      t.style.left = `${Math.random() * 45}%`;
      layer.appendChild(t);
      requestAnimationFrame(() => t.classList.add('is-active'));
      window.setTimeout(() => t.remove(), 1600);
    }
    window.setTimeout(spawn, 6000 + Math.random() * 9000);
  };
  window.setTimeout(spawn, 3500);
}

/* ---------------- the shell (Fidelity Pass Step 2) ----------------
   The frame is v1's: a floating centered glass pill (Home + the page
   menu), content scrolling beneath it in a centered column, and the
   module stage. Developer furniture (the module index, the engine line)
   lives in the Admin module, not the shell (D-F-7). */

async function renderShell(): Promise<void> {
  // Learn the running build before any module compiles are requested,
  // so their URLs are cache-busted to this build (see api.ts).
  const h = await getHealth().catch(() => null);
  if (h?.image) setBuildVersion(h.image);
  app.innerHTML = '';
  startTrails();

  const header = el('header', 'onscreen-menu');
  const bar = el('div', 'menu-bar');
  const barStart = el('span', 'bar-start');
  // The header control cluster (Fidelity Step 4, v1's bar_start seam):
  // modules contribute route furniture here — Spaces' New Space button
  // (topbar_primary) and the Welcome restore toggle (topbar_secondary).
  barStart.innerHTML = '<x-extension seam="bar_start"></x-extension>';
  bar.appendChild(barStart);
  bar.appendChild(el('span', 'menu-spacer'));

  const homeBtn = el('button', 'menu-btn') as HTMLButtonElement;
  homeBtn.title = 'Home';
  homeBtn.appendChild(icon('home'));
  homeBtn.addEventListener('click', () => { location.hash = '#/'; });
  bar.appendChild(homeBtn);

  const menuBtn = el('button', 'menu-btn') as HTMLButtonElement;
  menuBtn.title = 'Menu';
  menuBtn.appendChild(icon('menu'));
  const badge = el('span', 'menu-badge hidden', '0');
  menuBtn.appendChild(badge);
  bar.appendChild(menuBtn);

  const panel = el('nav', 'onscreen-menu-panel');
  const seamHost = el('div', 'frame-menu-seam');
  seamHost.innerHTML = '<x-extension seam="frame-menu"></x-extension>';
  panel.appendChild(seamHost);
  const outRow = document.createElement('a');
  outRow.className = 'frame-link';
  outRow.href = '#';
  outRow.appendChild(icon('logout'));
  outRow.appendChild(document.createTextNode(' Logout'));
  outRow.addEventListener('click', (ev) => {
    ev.preventDefault();
    setToken(null);
    void renderSignIn();
  });
  panel.appendChild(outRow);
  bar.appendChild(panel);
  header.appendChild(bar);
  app.appendChild(header);

  const closePanel = (): void => panel.classList.remove('open');
  menuBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    panel.classList.toggle('open');
  });
  document.addEventListener('click', (ev) => {
    if (!panel.contains(ev.target as Node) && ev.target !== menuBtn) closePanel();
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closePanel(); });
  panel.addEventListener('click', (ev) => {
    if ((ev.target as HTMLElement).closest('a')) closePanel();
  });

  const stage = el('main', 'router-stage');
  const inner = el('div', 'router-stage-inner');
  const moduleStage = el('div', 'module-stage');
  inner.appendChild(moduleStage);
  stage.appendChild(inner);
  app.appendChild(stage);

  const moduleHost = new WindowHost(moduleStage as HTMLDivElement);
  void moduleHost.composeInto(panel as HTMLElement);
  void moduleHost.composeInto(header as HTMLElement);

  // The holds badge: pending consent decisions announce themselves on
  // the menu button (the approvals module owns the queue itself).
  const pollBadge = async (): Promise<void> => {
    try {
      const { holds } = await listHolds();
      badge.textContent = String(holds.length);
      badge.classList.toggle('hidden', holds.length === 0);
    } catch { /* signed out or offline — the badge just stays as it was */ }
  };
  void pollBadge();
  window.setInterval(() => { void pollBadge(); }, 2500);

  // The citizen (the agent) is simply PRESENT, as in v1 — it mounts
  // with the shell and rests on every page; there is no launcher step.
  // A module declaring only `overlay` still gets the generic launcher.
  void (async () => {
    const { modules } = await getModules().catch(() => ({ modules: [] }));
    const citizen = modules.find((m) => m.status === 'loaded' && m.surfaces.includes('citizen') && m.citizenView);
    if (citizen) { void moduleHost.mountCitizen(citizen.author, citizen.name); return; }
    const overlayModule = modules.find((m) => m.status === 'loaded' && m.hasView && m.surfaces.includes('overlay'));
    if (!overlayModule) return;
    const launcher = el('button', 'overlay-launcher') as HTMLButtonElement;
    launcher.title = overlayModule.title;
    const img = document.createElement('img');
    img.src = '/static/astronaut_no_bg.webp';
    img.alt = overlayModule.title;
    launcher.appendChild(img);
    launcher.addEventListener('click', () => { void moduleHost.toggleOverlay(overlayModule.author, overlayModule.name); });
    document.body.appendChild(launcher);
  })();

  const routeFromHash = (): { author: string; name: string } | null => {
    const m = /^#\/m\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)(?:\?.*)?$/.exec(location.hash);
    return m ? { author: m[1], name: m[2] } : null;
  };
  let currentKey = '';

  async function renderRoute(): Promise<void> {
    const route = routeFromHash();
    const key = route ? `${route.author}/${route.name}` : 'landing';
    if (key === currentKey && moduleHost.currentModule) return;
    if (currentKey) saveScroll(currentKey);
    currentKey = key;
    try {
      if (route) {
        await moduleHost.mount(route.author, route.name);
      } else {
        const { modules } = await getModules().catch(() => ({ modules: [] }));
        const dash = modules.find((m) => m.id === '_core/dashboard' && m.status === 'loaded' && m.hasView);
        if (dash) await moduleHost.mount(dash.author, dash.name);
        else moduleStage.innerHTML = '<p class="muted">The dashboard module is not available.</p>';
      }
    } catch (e) {
      showToast(`Could not open that surface: ${e instanceof Error ? e.message : 'error'}`, 'error');
    }
    restoreScroll(key);
  }

  window.addEventListener('hashchange', () => { void renderRoute(); });
  await renderRoute();
}

async function boot(): Promise<void> {
  if (getToken()) {
    try {
      await listSessions();
      await renderShell();
      return;
    } catch {
      setToken(null);
    }
  }
  await renderSignIn();
}

void boot();
