import type { ModuleBroker } from 'ca:broker';

export function register(broker: ModuleBroker): void {
  broker.tools.handle('my_module_ping', async (_args, ctx) => {
    const n = Number((await ctx.storage.read('pings')) ?? '0') + 1;
    await ctx.storage.write('pings', String(n));
    return `pong (${n})`;
  });
}
