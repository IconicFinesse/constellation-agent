import { filterTurnRows, mergeTurnLogRecords } from "/modules/_core/diagnostics/turns.js";

// DIAGNOSTICS (v1.6). The store for the engine turn-log surface: it reads the
// bounded, content-free trail the engine already records (through the
// authenticated `space.api.engineLogRead` seam — no new endpoints, no direct
// file access to the log) and derives everything the page shows through the
// pure merge in `turns.js`.
//
// The Service tab reads the two agent config files to show which provider
// host and model each surface is configured with. It extracts ONLY the
// `api_endpoint` and `model` lines: the `api_key` field is never parsed,
// never stored in state, and never rendered.

const MODULE_VERSION = "1.0.0";
const LOAD_LIMIT_DEFAULT = 200;
const LOAD_LIMIT_MAX = 500;

const SURFACE_CONFIGS = Object.freeze([
  { label: "Onscreen agent", path: "~/config/onscreen-agent.yaml" },
  { label: "Admin agent", path: "~/config/admin-chat.yaml" }
]);

function asText(readResult) {
  if (typeof readResult === "string") return readResult;
  if (readResult && typeof readResult.content === "string") return readResult.content;
  return "";
}

// Reads ONE named field out of a flat YAML config. Used for `api_endpoint` and
// `model` only — see the header for the field discipline.
function configValue(raw, key) {
  const match = String(raw || "").match(new RegExp(`^${key}:\\s*(.*)$`, "mu"));
  if (!match) return "";
  return match[1].trim().replace(/^["']|["']$/gu, "");
}

// The HOST of a configured endpoint, and nothing else: the path and query of
// a provider URL are never shown on this page.
function endpointHostOf(endpoint) {
  const text = String(endpoint || "").trim();
  if (!text) return "";
  try {
    return new URL(text).host || "";
  } catch {
    return text.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "").split(/[/?#]/u)[0] || "";
  }
}

function readBuildField(key) {
  try {
    const reader = globalThis.space?.config;
    if (reader && typeof reader.get === "function") {
      return String(reader.get(key, "") || "").trim();
    }
  } catch {
    // Provenance is a nicety, never a failure: unknown is honest.
  }
  return "";
}

const model = {
  version: MODULE_VERSION,
  loading: false,
  error: "",
  tab: "turns",
  limit: LOAD_LIMIT_DEFAULT,
  outcomeFilter: "all",
  query: "",
  turns: [],
  visibleTurns: [],
  holds: [],
  stats: null,
  selectedTurnId: "",
  appVersion: "",
  appCommit: "",
  surfaces: [],

  get selectedTurn() {
    return this.turns.find((turn) => turn.turnId === this.selectedTurnId) || null;
  },

  async init() {
    await this.load();
  },

  async load() {
    this.loading = true;
    this.error = "";
    try {
      const limit = Math.min(LOAD_LIMIT_MAX, Math.max(1, Number(this.limit) || LOAD_LIMIT_DEFAULT));
      const result = await globalThis.space.api.engineLogRead({ limit });
      const merged = mergeTurnLogRecords(result?.records, result?.total);
      this.turns = merged.turns;
      this.holds = merged.holds;
      this.stats = merged.stats;
      if (this.selectedTurnId && !this.turns.some((turn) => turn.turnId === this.selectedTurnId)) {
        this.selectedTurnId = "";
      }
      this.refreshView();
      await this.loadService();
    } catch (error) {
      this.error = String(error?.message || error);
    } finally {
      this.loading = false;
    }
  },

  async loadService() {
    this.appVersion = readBuildField("SPACE_APP_VERSION");
    this.appCommit = readBuildField("SPACE_APP_COMMIT");
    const surfaces = [];
    for (const surface of SURFACE_CONFIGS) {
      let entry = { host: "", label: surface.label, model: "", path: surface.path };
      try {
        const raw = asText(await globalThis.space.api.fileRead(surface.path));
        if (raw) {
          entry = {
            ...entry,
            host: endpointHostOf(configValue(raw, "api_endpoint")),
            model: configValue(raw, "model")
          };
        }
      } catch {
        // A surface that is not configured yet reads as unconfigured, not as
        // an error on a page about other things.
      }
      surfaces.push(entry);
    }
    this.surfaces = surfaces;
  },

  refreshView() {
    this.visibleTurns = filterTurnRows(this.turns, {
      outcome: this.outcomeFilter,
      query: this.query
    });
  },

  setTab(tab) {
    this.tab = tab;
  },

  setOutcomeFilter(value) {
    this.outcomeFilter = String(value || "all");
    this.refreshView();
  },

  setQuery(value) {
    this.query = String(value || "");
    this.refreshView();
  },

  async setLimit(value) {
    this.limit = Number(value) || LOAD_LIMIT_DEFAULT;
    await this.load();
  },

  selectTurn(turnId) {
    this.selectedTurnId = this.selectedTurnId === turnId ? "" : String(turnId || "");
  },

  // --- formatting (display only; the data stays raw in `turns.js` rows) ---

  fmtTime(ts) {
    const parsed = Date.parse(String(ts || ""));
    if (!Number.isFinite(parsed)) return "—";
    return new Date(parsed).toLocaleString();
  },

  fmtDuration(ms) {
    const value = Number(ms) || 0;
    if (value < 1000) return `${Math.round(value)} ms`;
    return `${(value / 1000).toFixed(1)} s`;
  },

  fmtWait(ms) {
    if (ms === null || ms === undefined) return "—";
    return this.fmtDuration(ms);
  },

  fmtAge(ts) {
    const parsed = Date.parse(String(ts || ""));
    if (!Number.isFinite(parsed)) return "—";
    const seconds = Math.max(0, Math.round((Date.now() - parsed) / 1000));
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    return `${Math.floor(seconds / 86400)}d ago`;
  },

  // Tokens with honest nulls: a usage field the provider did not report shows
  // "not reported", never 0.
  fmtTokens(usage) {
    if (!usage || typeof usage !== "object") return "not reported";
    if (usage.totalTokens === null || usage.totalTokens === undefined) return "not reported";
    return `${Number(usage.totalTokens).toLocaleString()} total`;
  },

  fmtUsageLine(label, value) {
    return `${label}: ${value === null || value === undefined ? "not reported" : Number(value).toLocaleString()}`;
  },

  outcomeBadgeClass(turn) {
    if (turn.orphan) return "dg-badge dg-badge--stalled";
    switch (turn.outcome) {
      case "answered":
        return "dg-badge dg-badge--ok";
      case "held":
        return "dg-badge dg-badge--held";
      case "stalled":
      case "error":
        return "dg-badge dg-badge--bad";
      default:
        return "dg-badge";
    }
  },

  outcomeLabel(turn) {
    if (turn.orphan) return "stalled — no finish record";
    return turn.outcome || "—";
  },

  stepSummary(step) {
    if (!step || typeof step !== "object") return "";
    switch (step.type) {
      case "assistant-turn":
        return `iteration ${step.iteration} · ${step.textChars} chars · ${step.toolCallCount} tool call(s)`;
      case "dispatch":
        return `${step.tool} · ${step.status} · args ${step.argsBytes} B · result ${step.resultBytes} B`;
      case "hold-released":
        return `${step.tool} · released by ${step.actor || "—"} · waited ${this.fmtDuration(step.waitMs)} · final status ${step.status || "—"}`;
      case "turn-error":
        return `iteration ${step.iteration} · ${step.message || "error"}`;
      case "stalled":
        return `silence ${this.fmtDuration(step.silenceMs)} · window ${this.fmtDuration(step.windowMs)}`;
      case "display-claim-refused":
        return `${step.refusedCount} call(s) refused`;
      case "incomplete-arguments-refused":
        return `${step.incompleteCount} call(s) refused`;
      default:
        return step.type || "";
    }
  }
};

globalThis.space.fw.createStore("diagnostics", model);
