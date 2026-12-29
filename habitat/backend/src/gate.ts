// The consent gate broker. A gated dispatch registers a hold here and waits;
// the admin's decision (from the authenticated API) releases it. Holds are
// the product's trust core: nothing gated runs without a recorded decision.
//
// A hold is released ONLY by a decision — never by a client disappearing.
// The Phase 1 plan's contract is that a turn parks durably at the gate (it
// can wait hours); the Phase 2 reconnect battery (Step 4) proved the first
// implementation broke that contract by resolving holds as denied when the
// client's stream aborted. A closed tab is not a decision, so the gate no
// longer takes an abort signal at all: the turn detaches, the hold waits,
// and whoever holds the admin token — any window, any device — decides it.

export interface PendingHold {
  callId: string;
  turnId: string;
  sessionId: string;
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
   *  explicit approval. There is no other exit from this promise.
   *  0.98.0: a callId that is already waiting is refused (rejected
   *  promise) — overwriting the waiter would orphan the first hold. */
  request(hold: PendingHold): Promise<boolean> {
    if (this.waiters.has(hold.callId)) {
      return Promise.reject(new Error(`a hold with callId ${hold.callId} is already waiting`));
    }
    return new Promise<boolean>((resolve) => {
      this.waiters.set(hold.callId, { hold, resolve });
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
