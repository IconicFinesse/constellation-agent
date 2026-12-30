// DIAGNOSTICS TURN MERGE (v1.6). The pure half of the Diagnostics module: it
// turns the engine turn log's raw record stream into the rows the page renders.
//
// The record model it reads (owned by `framework/js/engine-swap/turn-log.js`
// and `server/api/engine_log.js`, mirrored here rather than imported so this
// file stays a dependency-free leaf a node suite can exercise directly):
//
//   - a turn writes a `started` record before its first model call and a
//     `finished` record when it settles, both sharing one `turnId`;
//   - a `started` record with NO matching `finished` is an ORPHAN — the turn
//     wedged (or its tab died) before it could report. That is the stall
//     signature this module exists to surface, so an orphan's display outcome
//     is `stalled`, distinct from a finished record whose outcome is `stalled`
//     only in that the orphan also carries `orphan: true`;
//   - a `finished` record with no `started` twin is a complete turn on its own
//     (records written before the started/finished pairing, and the short
//     release records a denied or cancelled hold leaves behind);
//   - `usage` is NULLABLE end to end: `null` means the provider reported
//     nothing, which is a different fact from zero and is preserved as `null`.
//
// Everything here is a pure function of the records array. No I/O, no DOM, no
// `space` — the store owns fetching and this file owns the derivation, so the
// two can never drift into two readings of the same trail.

export const DIAGNOSTICS_OUTCOMES = Object.freeze([
  "answered",
  "display-refused",
  "error",
  "held",
  "iteration-cap",
  "stalled",
  "stopped"
]);

function asRecordList(records) {
  return (Array.isArray(records) ? records : []).filter(
    (record) => record && typeof record === "object"
  );
}

function tsOf(record) {
  const ts = String(record?.ts || "");

  return ts;
}

function timeOf(record) {
  const parsed = Date.parse(tsOf(record));

  return Number.isFinite(parsed) ? parsed : 0;
}

// One merged turn row. `started` / `finished` are the raw records (either may
// be null); every other field is derived ONCE here so the list, the detail
// view and the stats can never disagree about what a turn was.
function toTurnRow({ finished = null, started = null } = {}) {
  const anchor = finished || started || {};
  const orphan = Boolean(started) && !finished;
  const steps = Array.isArray(finished?.steps) ? finished.steps : [];
  const dispatches = steps.filter((step) => step?.type === "dispatch");

  return {
    dispatches,
    durationMs: Number(finished?.durationMs) || 0,
    finishedTs: finished ? tsOf(finished) : "",
    iterations: Number(finished?.iterations) || 0,
    model: String(anchor.model || ""),
    // An orphan's outcome is DERIVED: the turn never reported one, and the
    // honest word for a turn that began and never finished is `stalled`.
    outcome: orphan ? "stalled" : String(finished?.outcome || ""),
    orphan,
    sessionId: String(anchor.sessionId || ""),
    startedTs: started ? tsOf(started) : tsOf(finished),
    steps,
    tier: String(anchor.tier || ""),
    toolCount: Number(finished?.toolCount) || 0,
    turnId: String(anchor.turnId || ""),
    usage: finished?.usage && typeof finished.usage === "object" ? finished.usage : null,
    wireMessageCount: Number(finished?.wireMessageCount) || 0
  };
}

// Merges the raw record stream into turn rows (newest first), the holds list
// (newest first) and the summary stats.
//
// Holds are derived in CHRONOLOGICAL order because the join is temporal: a
// `hold-released` step releases the most recent still-unreleased held dispatch
// of the same tool. The gate holds at most one call at a time, so at most one
// unreleased hold per tool can exist at any moment and the join is exact. A
// release whose held turn already scrolled out of the ring still lists, with
// `heldTurnId: ""` — the release is a fact even when its hold is gone.
export function mergeTurnLogRecords(records, total = null) {
  const list = asRecordList(records);
  const byTurnId = new Map();

  for (const record of list) {
    const turnId = String(record.turnId || "");

    if (!turnId) {
      continue;
    }

    const pair = byTurnId.get(turnId) || { finished: null, started: null };

    if (record.status === "started") {
      pair.started = record;
    } else {
      pair.finished = record;
    }

    byTurnId.set(turnId, pair);
  }

  const turns = [...byTurnId.values()].map((pair) => toTurnRow(pair));

  turns.sort((a, b) => {
    const byTime = timeOf({ ts: b.finishedTs || b.startedTs }) - timeOf({ ts: a.finishedTs || a.startedTs });

    return byTime !== 0 ? byTime : b.turnId.localeCompare(a.turnId);
  });

  // Holds, joined in the records' own stream order (the log is append-only, so
  // stream order IS chronological order — no timestamp re-sort can disagree
  // with it), presented newest first below.
  const holds = [];
  const unreleasedByTool = new Map();

  for (const record of list) {
    if (record.status === "started" || !Array.isArray(record.steps)) {
      continue;
    }

    const recordTs = tsOf(record);
    const recordTurnId = String(record.turnId || "");

    for (const step of record.steps) {
      if (step?.type === "dispatch" && String(step.status || "") === "held") {
        const hold = {
          actor: "",
          heldTs: recordTs,
          heldTurnId: recordTurnId,
          releaseStatus: "",
          releaseTs: "",
          released: false,
          tool: String(step.tool || ""),
          waitMs: null
        };

        holds.push(hold);
        unreleasedByTool.set(hold.tool, hold);
      }

      if (step?.type === "hold-released") {
        const tool = String(step.tool || "");
        const existing = unreleasedByTool.get(tool);
        const release = {
          actor: String(step.actor || ""),
          releaseStatus: String(step.status || ""),
          releaseTs: recordTs,
          released: true,
          waitMs: Number.isFinite(Number(step.waitMs)) ? Number(step.waitMs) : null
        };

        if (existing) {
          Object.assign(existing, release);
          unreleasedByTool.delete(tool);
        } else {
          holds.push({
            actor: release.actor,
            heldTs: "",
            heldTurnId: "",
            releaseStatus: release.releaseStatus,
            releaseTs: release.releaseTs,
            released: true,
            tool,
            waitMs: release.waitMs
          });
        }
      }
    }
  }

  holds.sort((a, b) => {
    const byTime = timeOf({ ts: b.heldTs || b.releaseTs }) - timeOf({ ts: a.heldTs || a.releaseTs });

    return byTime !== 0 ? byTime : b.tool.localeCompare(a.tool);
  });

  const countsByOutcome = {};

  for (const outcome of DIAGNOSTICS_OUTCOMES) {
    countsByOutcome[outcome] = 0;
  }

  for (const turn of turns) {
    if (Object.prototype.hasOwnProperty.call(countsByOutcome, turn.outcome)) {
      countsByOutcome[turn.outcome] += 1;
    }
  }

  const oldest = list.reduce(
    (min, record) => {
      const time = timeOf(record);

      return time && (min === 0 || time < min) ? time : min;
    },
    0
  );

  return {
    holds,
    stats: {
      countsByOutcome,
      heldCount: holds.length,
      oldestTs: oldest ? new Date(oldest).toISOString() : "",
      recordsHeld: list.length,
      releasedCount: holds.filter((hold) => hold.released).length,
      stalledCount: turns.filter((turn) => turn.outcome === "stalled").length,
      totalKnown: Number.isFinite(Number(total)) ? Number(total) : list.length,
      turnCount: turns.length,
      unreleasedCount: holds.filter((hold) => !hold.released).length
    },
    turns
  };
}

// The Turns-tab filter. `outcome: "stalled"` matches BOTH orphan turns and
// finished `stalled` outcomes, because an orphan's derived outcome IS
// `stalled` — one filter word, both stall shapes. The text query matches the
// model name and every tool name the turn dispatched or held/released.
export function filterTurnRows(turns, { outcome = "all", query = "" } = {}) {
  const list = Array.isArray(turns) ? turns : [];
  const wanted = String(outcome || "all");
  const needle = String(query || "").trim().toLowerCase();

  return list.filter((turn) => {
    if (wanted !== "all" && turn.outcome !== wanted) {
      return false;
    }

    if (!needle) {
      return true;
    }

    if (String(turn.model || "").toLowerCase().includes(needle)) {
      return true;
    }

    return turn.steps.some((step) => String(step?.tool || "").toLowerCase().includes(needle));
  });
}
