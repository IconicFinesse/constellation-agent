// CA 2.0 window — the thin shell. Sign-in, the frame, and the module
// host's stage; every surface the user touches is a module (Step 7).
import { getToken, setToken, getHealth, listSessions, setup, login, getModules } from './api.js';
import { WindowHost } from './host.js';

const app = document.getElementById('app') as HTMLDivElement;

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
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

/* ---------------- the shell (Phase 2B Step 7: frame + host only) ----------------
   The shell is sign-in, the frame (title, the frame-menu seam, engine
   line, sign-out), and the module stage with its index nav. Every surface
   is a module now: chat (_core/agent), dashboard (_core/dashboard),
   approvals (_core/approvals), admin (_core/admin). */

async function renderShell(): Promise<void> {
  app.innerHTML = '';
  const shell = el('div', 'shell');
  const top = el('div', 'topbar');
  top.appendChild(el('span', 'title', 'Constellation Agent'));
  const frameMenu = el('span', 'frame-menu');
  frameMenu.innerHTML = '<x-extension seam="frame-menu"></x-extension>';
  top.appendChild(frameMenu);
  top.appendChild(el('span', 'spacer'));
  const health = await getHealth().catch(() => null);
  if (health) top.appendChild(el('span', 'who', `engine ${health.image}`));
  const out = el('button', '', 'Sign out') as HTMLButtonElement;
  out.addEventListener('click', () => { setToken(null); void renderSignIn(); });
  top.appendChild(out);
  shell.appendChild(top);

  const body = el('div', 'body');
  const mainCol = el('main', 'maincol');
  const modulesPanel = el('div', 'holds-panel');
  mainCol.append(modulesPanel);
  body.append(mainCol);
  shell.appendChild(body);
  app.appendChild(shell);

  const moduleStage = el('div', 'module-stage');
  const moduleHost = new WindowHost(moduleStage as HTMLDivElement);
  async function renderModules(deepLink?: { author: string; name: string }): Promise<void> {
    modulesPanel.innerHTML = '';
    const layout = el('div', 'modules-layout');
    const nav = el('div', 'module-nav');
    nav.appendChild(el('h3', '', 'Modules'));
    layout.append(nav, moduleStage);
    modulesPanel.appendChild(layout);
    const { modules } = await getModules().catch(() => ({ modules: [] }));
    for (const m of modules) {
      const b = el('button', 'module-link', `${m.icon || '◆'} ${m.title}`) as HTMLButtonElement;
      if (!m.hasView || m.status !== 'loaded') b.disabled = true;
      b.addEventListener('click', () => {
        history.replaceState(null, '', `#/m/${m.author}/${m.name}`);
        void moduleHost.mount(m.author, m.name).catch((e) => { moduleStage.innerHTML = ''; moduleStage.appendChild(el('p', 'muted', `Mount failed: ${e instanceof Error ? e.message : 'error'}`)); });
      });
      nav.appendChild(b);
      nav.appendChild(el('div', 'module-sub', m.status === 'loaded' ? m.id : `${m.id} — ${m.status}`));
    }
    if (!modules.length) nav.appendChild(el('p', 'muted', 'No modules discovered.'));
    if (deepLink) {
      await moduleHost.mount(deepLink.author, deepLink.name).catch(() => { /* stage shows the error path */ });
    } else if (!moduleHost.currentModule) {
      // The landing mount is the dashboard — the home surface.
      const dash = modules.find((m) => m.id === '_core/dashboard' && m.status === 'loaded' && m.hasView);
      if (dash) await moduleHost.mount(dash.author, dash.name).catch(() => { /* stage shows the error path */ });
      else moduleStage.innerHTML = '<p class="muted">Pick a module — its view mounts here, composed through the host.</p>';
    }
  }
  void moduleHost.composeInto(frameMenu as HTMLElement);
  // The overlay launcher (Step 8): if any loaded module declares the
  // overlay surface, a floating button toggles its second mount.
  void (async () => {
    const { modules } = await getModules().catch(() => ({ modules: [] }));
    const overlayModule = modules.find((m) => m.status === 'loaded' && m.hasView && m.surfaces.includes('overlay'));
    if (!overlayModule) return;
    const launcher = el('button', 'overlay-launcher', overlayModule.icon || '✦') as HTMLButtonElement;
    launcher.title = `${overlayModule.title} — overlay`;
    launcher.addEventListener('click', () => { void moduleHost.toggleOverlay(overlayModule.author, overlayModule.name); });
    document.body.appendChild(launcher);
  })();
  const routeFromHash = (): { author: string; name: string } | null => {
    const m = /^#\/m\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)$/.exec(location.hash);
    return m ? { author: m[1], name: m[2] } : null;
  };
  window.addEventListener('hashchange', () => {
    const r = routeFromHash();
    if (r && moduleHost.currentModule !== `${r.author}/${r.name}`) void renderModules(r);
  });
  const deep = routeFromHash();
  void renderModules(deep ?? undefined);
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
