import type { ModuleHostApi, ModuleStore } from 'ca:host';

export function createStore(host: ModuleHostApi): ModuleStore {
  let live = false;
  return {
    async mount(el) {
      live = true;
      const line = el.querySelector('#ref-line');
      try {
        const modules = await host.api.modules();
        const me = modules.find((m) => m.id === host.moduleId);
        // The storage door (Phase 4 Step 6): this module's own
        // server-half storage, read back through the broker — the
        // pings counter the reference_ping tool maintains.
        let storageLine = '';
        try {
          const read = await host.api.moduleStorage('pings');
          if ('file' in read && read.file.content !== undefined) storageLine = ` Storage door: pings reads back "${read.file.content}" — the counter the tool keeps, visible from the window.`;
        } catch { /* no pings yet — the door answered with a 404-shaped refusal, which is also the contract working */ }
        if (line) {
          line.textContent = me
            ? `Index says: ${me.id} is ${me.status}, ${modules.length} modules discovered. This store ran, the broker answered.${storageLine}`
            : 'Index did not list this module — that itself is the report.';
        }
        // Context-provider contract (OS Item 5): concise summary with the
        // module's own two permitted actions. The host supplies provenance;
        // unmount clears it so the context disappears with the provider.
        const ok = await host.shell.publishContext('reference', {
          summary: me ? `Reference app is open (worked example; ${modules.length} modules discovered).` : 'Reference app is open.',
          actions: ['open', 'settings'],
        });
        if (!live && ok) host.shell.clearContext('reference');
      } catch (err) {
        if (line) line.textContent = `Brokered API failed: ${err instanceof Error ? err.message : 'unknown error'}`;
      }
    },
    unmount() {
      live = false;
      host.shell.clearContext('reference');
    },
  };
}
