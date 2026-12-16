// The consent gate broker. A gated dispatch registers a hold here and waits;
// the admin's decision (from the authenticated API) releases it. Holds are
// the product's trust core: nothing gated runs without a recorded decision,
// and an interrupted wait resolves as denied-by-interruption, never approved.

export interface PendingHold {
  callId: string;
  turnId: string;
  tool: string;
  args: Record<string, unknown>;
  reason: string;
  createdTs: number;
}

interface Waiter {
  hold: PendingHold;
  resolve: (approved: boolean) => void;
}

export class GateBroker {
  private waiters = new Map<string, Waiter>();

  /** Register a hold and wait for the decision. Resolves true only on an
   *  explicit approval. */
  request(hold: PendingHold, signal?: AbortSignal): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.waiters.set(hold.callId, { hold, resolve });
      if (signal) {
        signal.addEventListener('abort', () => {
          if (this.waiters.delete(hold.callId)) resolve(false);
        }, { once: true });
      }
    });
  }

  /** The admin's decision. Returns the hold it released, or null. */
  decide(callId: string, approved: boolean): PendingHold | null {
    const w = this.waiters.get(callId);
    if (!w) return null;
    this.waiters.delete(callId);
    w.resolve(approved);
    return w.hold;
  }

  list(): PendingHold[] {
    return [...this.waiters.values()].map((w) => w.hold);
  }
}
