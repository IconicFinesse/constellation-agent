// CA 2.0 window — the thin shell. Sign-in, the floating frame, and the
// module host's stage; every surface the user touches is a module.
import { getToken, setToken, getHealth, setBuildVersion, listSessions, setup, login, getModules } from './api.js';
import { WindowHost, showToast } from './host.js';

const app = document.getElementById('app') as HTMLDivElement;
const skipLink = document.querySelector<HTMLAnchorElement>('.skip-to-main');

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/* ---------------- sign-in (Step 1) ---------------- */

async function renderSignIn(): Promise<void> {
  if (skipLink) skipLink.hidden = true;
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

/* ---------------- the shell ----------------
   The shell is a mount point and a stage. The top bar belongs to the
   _core/topbar module (0.82.0): the shell offers it one seam
   (shell-bar) and the module owns the bar's markup, styling, menus,
   holds badge, and the seams it hosts for everyone else. Developer
   furniture (the module index, the engine line) lives in the Admin
   module, not the shell (D-F-7). */

let dockObserver: ResizeObserver | null = null;
let dockResizeHandler: (() => void) | null = null;

async function renderShell(): Promise<void> {
  // Learn the running build before any module compiles are requested,
  // so their URLs are cache-busted to this build (see api.ts).
  const h = await getHealth().catch(() => null);
  if (h?.image) setBuildVersion(h.image);
  dockObserver?.disconnect();
  dockObserver = null;
  if (dockResizeHandler) window.removeEventListener('resize', dockResizeHandler);
  dockResizeHandler = null;
  app.innerHTML = '';
  startTrails();

  const header = el('header', 'onscreen-menu');
  header.innerHTML = '<x-extension seam="shell-bar"></x-extension>';
  app.appendChild(header);

  // Dock mount point (0.109.0): persistent launcher/search surface owned
  // by the _core/dock module, read by shell.chrome() for collision-aware
  // placement. It sits outside the stage so navigation never unmounts it.
  const dockHost = el('footer', 'onscreen-dock');
  dockHost.innerHTML = '<x-extension seam="dock-bar"></x-extension>';
  app.appendChild(dockHost);

  // OS-5 (0.115.0): measure the real Dock (wrapping/More-capable) and
  // publish the clearance tokens the stage, dashboard, agent and toasts use.
  // Layout fill (0.121.1): also publish the measured top-bar bottom
  // (--os-bar-inset) and the Dock's top edge (--os-dock-inset) so surfaces
  // that fill the space between the bars (the Desktop) follow the real bars
  // instead of the static clearance tokens, which reserve a fixed bar
  // height and the composer clearance.
  dockResizeHandler = () => {
    const rootStyle = document.documentElement.style;
    const barRect = header.getBoundingClientRect();
    const barInset = Math.max(0, Math.ceil(barRect.bottom));
    if (!barInset || barRect.height <= 0) rootStyle.removeProperty('--os-bar-inset');
    else rootStyle.setProperty('--os-bar-inset', `${barInset}px`);
    const rect = dockHost.getBoundingClientRect();
    const dockInset = Math.max(0, Math.ceil(window.innerHeight - rect.top));
    if (!dockInset || rect.height <= 0) {
      rootStyle.removeProperty('--os-dock-height');
      rootStyle.removeProperty('--os-dock-clearance');
      rootStyle.removeProperty('--os-dock-inset');
      return;
    }
    const citizen = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--os-citizen-clearance')) || 64;
    rootStyle.setProperty('--os-dock-height', `${Math.ceil(rect.height)}px`);
    rootStyle.setProperty('--os-dock-clearance', `${dockInset + 10 + Math.ceil(citizen)}px`);
    rootStyle.setProperty('--os-dock-inset', `${dockInset}px`);
  };
  dockResizeHandler();
  dockObserver = new ResizeObserver(dockResizeHandler);
  dockObserver.observe(dockHost);
  dockObserver.observe(header as HTMLElement);
  window.addEventListener('resize', dockResizeHandler);
  window.requestAnimationFrame(() => dockResizeHandler?.());

  // Sign-out is the shell's one retained bar duty: the token and the
  // sign-in screen live here, so the topbar module asks via event.
  document.addEventListener('ca:sign-out', () => {
    setToken(null);
    void renderSignIn();
  });

  const stage = el('main', 'router-stage');
  stage.id = 'main-content';
  stage.tabIndex = -1;
  const inner = el('div', 'router-stage-inner');
  const moduleStage = el('div', 'module-stage');
  inner.appendChild(moduleStage);
  stage.appendChild(inner);
  app.appendChild(stage);

  // Skip link: jump straight into the active app's main region. preventDefault
  // keeps the hash router untouched (hash links are routes in this shell).
  if (skipLink) {
    skipLink.hidden = false;
    skipLink.onclick = (ev) => {
      ev.preventDefault();
      stage.focus();
    };
  }

  const moduleHost = new WindowHost(moduleStage as HTMLDivElement);
  moduleHost.setChromeElements(header as HTMLElement, dockHost as HTMLElement);
  moduleHost.startShellIntents();
  void moduleHost.composeInto(header as HTMLElement);
  void moduleHost.composeInto(dockHost as HTMLElement).then(() => {
    dockResizeHandler?.();
    window.requestAnimationFrame(() => dockResizeHandler?.());
    window.setTimeout(() => dockResizeHandler?.(), 250);
    void document.fonts?.ready.then(() => dockResizeHandler?.());
  });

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
  dockResizeHandler?.();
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
