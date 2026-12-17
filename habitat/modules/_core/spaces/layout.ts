// The space layout engine — a faithful TypeScript port of v1's
// spaces/layout.js + the size half of widget-sdk-core.js (Phase 3
// Step 2). Ported, not redesigned: same constants, same coercion,
// same first-fit placement and centered packing behavior. Grid
// coordinates are unbounded integers (clamped to ±4096); sizes clamp
// to 24x24; positions are "col,row" tokens, sizes "colsxrows" tokens
// or preset names.

export const GRID_COORD_MIN = -4096;
export const GRID_COORD_MAX = 4096;
export const MAX_WIDGET_COLS = 24;
export const MAX_WIDGET_ROWS = 24;
export const DEFAULT_WIDGET_POSITION = { col: 0, row: 0 };
export const DEFAULT_WIDGET_SIZE = { cols: 6, rows: 3 };
export const WIDGET_SIZE_PRESETS: Record<string, { cols: number; rows: number }> = {
  small: { cols: 4, rows: 2 },
  medium: { cols: 6, rows: 3 },
  large: { cols: 8, rows: 4 },
  tall: { cols: 4, rows: 5 },
  full: { cols: 12, rows: 4 },
};

export interface WidgetPosition { col: number; row: number }
export interface WidgetSize { cols: number; rows: number; preset?: string }
interface Rect { left: number; top: number; right: number; bottom: number; widgetId: string }

function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function coercePositionObject(position: { col?: unknown; row?: unknown; x?: unknown; y?: unknown } | null | undefined, fallbackPosition: WidgetPosition = DEFAULT_WIDGET_POSITION): WidgetPosition {
  return {
    col: clampInteger(position?.col ?? position?.x, GRID_COORD_MIN, GRID_COORD_MAX, fallbackPosition.col),
    row: clampInteger(position?.row ?? position?.y, GRID_COORD_MIN, GRID_COORD_MAX, fallbackPosition.row),
  };
}

function resolveFallbackPosition(fallback: unknown): WidgetPosition {
  if (fallback && typeof fallback === 'object' && !Array.isArray(fallback)) return coercePositionObject(fallback as never, DEFAULT_WIDGET_POSITION);
  if (typeof fallback === 'string') {
    const match = fallback.trim().match(/^(-?\d+)\s*,\s*(-?\d+)$/u);
    if (match) return coercePositionObject({ col: match[1], row: match[2] }, DEFAULT_WIDGET_POSITION);
  }
  if (Array.isArray(fallback) && fallback.length >= 2) return coercePositionObject({ col: fallback[0], row: fallback[1] }, DEFAULT_WIDGET_POSITION);
  return { col: DEFAULT_WIDGET_POSITION.col, row: DEFAULT_WIDGET_POSITION.row };
}

export function normalizeWidgetPosition(position: unknown, fallback: unknown = DEFAULT_WIDGET_POSITION): WidgetPosition {
  const fallbackPosition = resolveFallbackPosition(fallback);
  if (typeof position === 'string') {
    const match = position.trim().match(/^(-?\d+)\s*,\s*(-?\d+)$/u);
    if (match) return coercePositionObject({ col: match[1], row: match[2] }, fallbackPosition);
  }
  if (Array.isArray(position) && position.length >= 2) return coercePositionObject({ col: position[0], row: position[1] }, fallbackPosition);
  if (position && typeof position === 'object') return coercePositionObject(position as never, fallbackPosition);
  return { col: fallbackPosition.col, row: fallbackPosition.row };
}

export function positionToToken(position: unknown, fallback: unknown = DEFAULT_WIDGET_POSITION): string {
  const p = normalizeWidgetPosition(position, fallback);
  return `${p.col},${p.row}`;
}

function coerceSizeObject(size: { cols?: unknown; rows?: unknown; width?: unknown; height?: unknown } | null | undefined, fallbackSize: WidgetSize = DEFAULT_WIDGET_SIZE): WidgetSize {
  return {
    cols: clampInteger(size?.cols ?? size?.width, 1, MAX_WIDGET_COLS, fallbackSize.cols),
    rows: clampInteger(size?.rows ?? size?.height, 1, MAX_WIDGET_ROWS, fallbackSize.rows),
  };
}

function resolveFallbackSize(fallback: unknown): WidgetSize {
  if (fallback && typeof fallback === 'object' && !Array.isArray(fallback)) return coerceSizeObject(fallback as never, DEFAULT_WIDGET_SIZE);
  if (typeof fallback === 'string' || Array.isArray(fallback)) return normalizeWidgetSize(fallback, DEFAULT_WIDGET_SIZE);
  return { cols: DEFAULT_WIDGET_SIZE.cols, rows: DEFAULT_WIDGET_SIZE.rows };
}

export function normalizeWidgetSize(size: unknown, fallback: unknown = DEFAULT_WIDGET_SIZE): WidgetSize {
  if (typeof size === 'string') {
    const key = size.trim().toLowerCase();
    const preset = WIDGET_SIZE_PRESETS[key];
    if (preset) return { cols: preset.cols, preset: key, rows: preset.rows };
    const tokenMatch = key.match(/^(\d+)\s*x\s*(\d+)$/u);
    if (tokenMatch) return normalizeWidgetSize({ cols: tokenMatch[1], rows: tokenMatch[2] }, fallback);
  }
  if (Array.isArray(size) && size.length >= 2) return normalizeWidgetSize({ cols: size[0], rows: size[1] }, fallback);
  if (size && typeof size === 'object') return coerceSizeObject(size as never, resolveFallbackSize(fallback));
  if (fallback !== DEFAULT_WIDGET_SIZE) return normalizeWidgetSize(fallback, DEFAULT_WIDGET_SIZE);
  return { cols: DEFAULT_WIDGET_SIZE.cols, rows: DEFAULT_WIDGET_SIZE.rows };
}

export function sizeToToken(size: unknown, fallback: unknown = DEFAULT_WIDGET_SIZE): string {
  const s = normalizeWidgetSize(size, fallback);
  return `${s.cols}x${s.rows}`;
}

export function getRenderedWidgetSize(size: unknown, minimized = false): WidgetSize {
  const normalized = normalizeWidgetSize(size, DEFAULT_WIDGET_SIZE);
  if (!minimized) return normalized;
  return { ...normalized, rows: 1 };
}

export function clampWidgetPosition(position: unknown, size: unknown): WidgetPosition {
  const normalizedSize = normalizeWidgetSize(size, DEFAULT_WIDGET_SIZE);
  const normalizedPosition = normalizeWidgetPosition(position, DEFAULT_WIDGET_POSITION);
  return {
    col: Math.min(GRID_COORD_MAX - normalizedSize.cols + 1, Math.max(GRID_COORD_MIN, normalizedPosition.col)),
    row: Math.min(GRID_COORD_MAX - normalizedSize.rows + 1, Math.max(GRID_COORD_MIN, normalizedPosition.row)),
  };
}

function createRect(widgetId: string, position: WidgetPosition, size: WidgetSize): Rect {
  const clamped = clampWidgetPosition(position, size);
  return { bottom: clamped.row + size.rows - 1, left: clamped.col, right: clamped.col + size.cols - 1, top: clamped.row, widgetId };
}

function doRectsOverlap(a: Rect, b: Rect): boolean {
  return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
}

function canPlaceRect(position: WidgetPosition, size: WidgetSize, occupied: Rect[]): boolean {
  const next = createRect('', position, size);
  return occupied.every((r) => !doRectsOverlap(next, r));
}

function buildColumnSearchOrder(startCol: number, radius: number): number[] {
  const columns = [startCol];
  for (let offset = 1; offset <= radius; offset += 1) columns.push(startCol + offset, startCol - offset);
  return columns.filter((v, i, all) => all.indexOf(v) === i);
}

function findFirstAvailablePosition(size: WidgetSize, occupied: Rect[], preferredPosition: unknown = DEFAULT_WIDGET_POSITION): WidgetPosition {
  const normalizedSize = normalizeWidgetSize(size, DEFAULT_WIDGET_SIZE);
  const normalizedPosition = clampWidgetPosition(preferredPosition, normalizedSize);
  const minCol = GRID_COORD_MIN;
  const maxCol = GRID_COORD_MAX - normalizedSize.cols + 1;
  const columnSearchOrder = buildColumnSearchOrder(Math.min(maxCol, Math.max(minCol, normalizedPosition.col)), GRID_COORD_MAX - GRID_COORD_MIN);
  for (let row = normalizedPosition.row; row <= GRID_COORD_MAX - normalizedSize.rows + 1; row += 1) {
    for (const currentCol of columnSearchOrder) {
      if (currentCol < minCol || currentCol > maxCol) continue;
      const position = { col: currentCol, row };
      if (canPlaceRect(position, normalizedSize, occupied)) return position;
    }
  }
  return { col: normalizedPosition.col, row: normalizedPosition.row };
}

export interface ResolveLayoutInput {
  anchorMinimized?: boolean;
  anchorPosition?: unknown;
  anchorSize?: unknown;
  anchorWidgetId?: string;
  minimizedWidgetIds?: string[];
  widgetIds?: string[];
  widgetPositions?: Record<string, unknown>;
  widgetSizes?: Record<string, unknown>;
}

export function resolveSpaceLayout(input: ResolveLayoutInput = {}): { minimizedMap: Record<string, boolean>; positions: Record<string, WidgetPosition>; renderedSizes: Record<string, WidgetSize> } {
  const { anchorMinimized = undefined, anchorPosition = undefined, anchorSize = undefined, anchorWidgetId = '', minimizedWidgetIds = [], widgetIds = [], widgetPositions = {}, widgetSizes = {} } = input;
  const minimizedSet = new Set(Array.isArray(minimizedWidgetIds) ? minimizedWidgetIds : []);
  const entries = widgetIds.map((widgetId, index) => {
    const preferredPosition = widgetId === anchorWidgetId && anchorPosition !== undefined
      ? normalizeWidgetPosition(anchorPosition, widgetPositions[widgetId] || DEFAULT_WIDGET_POSITION)
      : normalizeWidgetPosition(widgetPositions[widgetId], DEFAULT_WIDGET_POSITION);
    const minimized = widgetId === anchorWidgetId && anchorMinimized !== undefined ? Boolean(anchorMinimized) : minimizedSet.has(widgetId);
    const storedSize = widgetId === anchorWidgetId && anchorSize !== undefined
      ? normalizeWidgetSize(anchorSize, widgetSizes[widgetId] || DEFAULT_WIDGET_SIZE)
      : normalizeWidgetSize(widgetSizes[widgetId], DEFAULT_WIDGET_SIZE);
    return { index, minimized, preferredPosition, renderedSize: getRenderedWidgetSize(storedSize, minimized), storedSize, widgetId };
  });
  entries.sort((left, right) => {
    if (left.widgetId === anchorWidgetId && right.widgetId !== anchorWidgetId) return -1;
    if (right.widgetId === anchorWidgetId && left.widgetId !== anchorWidgetId) return 1;
    if (left.preferredPosition.row !== right.preferredPosition.row) return left.preferredPosition.row - right.preferredPosition.row;
    if (left.preferredPosition.col !== right.preferredPosition.col) return left.preferredPosition.col - right.preferredPosition.col;
    return left.index - right.index;
  });
  const occupiedRects: Rect[] = [];
  const positions: Record<string, WidgetPosition> = {};
  const renderedSizes: Record<string, WidgetSize> = {};
  const minimizedMap: Record<string, boolean> = {};
  entries.forEach((entry) => {
    const resolvedPosition = findFirstAvailablePosition(entry.renderedSize, occupiedRects, entry.preferredPosition);
    positions[entry.widgetId] = resolvedPosition;
    renderedSizes[entry.widgetId] = entry.renderedSize;
    minimizedMap[entry.widgetId] = entry.minimized;
    occupiedRects.push(createRect(entry.widgetId, resolvedPosition, entry.renderedSize));
  });
  return { minimizedMap, positions, renderedSizes };
}

interface PackingEntry { area: number; index: number; size: WidgetSize; widgetId: string }

function buildPackingEntries(widgetIds: string[] = [], widgetSizes: Record<string, unknown> = {}): PackingEntry[] {
  return widgetIds.map((widgetId, index) => {
    const size = normalizeWidgetSize(widgetSizes?.[widgetId], DEFAULT_WIDGET_SIZE);
    return { area: size.cols * size.rows, index, size, widgetId };
  });
}

const PACKING_VIEWPORT_HEADROOM_COLS = 2;

function sortPackingEntries(entries: PackingEntry[]): PackingEntry[] {
  return [...entries].sort((left, right) => {
    if (right.area !== left.area) return right.area - left.area;
    if (right.size.cols !== left.size.cols) return right.size.cols - left.size.cols;
    if (right.size.rows !== left.size.rows) return right.size.rows - left.size.rows;
    return left.index - right.index;
  });
}

function resolvePackingWidthThresholdWithMode(entries: PackingEntry[], viewportCols = 0, capToTotalWidth = true): number {
  if (!entries.length) return 1;
  const maxWidgetWidth = entries.reduce((m, e) => Math.max(m, e.size.cols), 1);
  const totalWidth = entries.reduce((sum, e) => sum + e.size.cols, 0);
  const normalizedViewportCols = Number.isFinite(viewportCols) && viewportCols > 0 ? Math.max(1, Math.floor(viewportCols) - PACKING_VIEWPORT_HEADROOM_COLS) : totalWidth;
  if (!capToTotalWidth) return Math.max(maxWidgetWidth, normalizedViewportCols);
  return Math.max(maxWidgetWidth, Math.min(totalWidth, Math.max(maxWidgetWidth, normalizedViewportCols)));
}

function resolvePackingWidthThreshold(entries: PackingEntry[], viewportCols = 0): number {
  return resolvePackingWidthThresholdWithMode(entries, viewportCols, true);
}

function isScanCellOccupied(position: WidgetPosition, occupied: Rect[]): boolean {
  return !canPlaceRect(position, { cols: 1, rows: 1 }, occupied);
}

function findPhysicallyFittingEntry(entries: PackingEntry[], position: WidgetPosition, widthThreshold: number, occupied: Rect[]): PackingEntry | null {
  for (const entry of entries) {
    if (position.col + entry.size.cols > widthThreshold) continue;
    if (!canPlaceRect(position, entry.size, occupied)) continue;
    return entry;
  }
  return null;
}

function buildFirstFitPackedPositions(entries: PackingEntry[], widthThreshold: number, options: { occupiedRects?: Rect[]; startRow?: number } = {}): Record<string, WidgetPosition> {
  const occupiedRects: Rect[] = Array.isArray(options.occupiedRects) ? [...options.occupiedRects] : [];
  const positions: Record<string, WidgetPosition> = {};
  const remainingEntries = sortPackingEntries(entries);
  let row = Number.isFinite(options.startRow) ? Math.max(0, Math.floor(options.startRow as number)) : 0;
  while (remainingEntries.length) {
    for (let col = 0; col < widthThreshold; col += 1) {
      const candidatePosition = { col, row };
      if (isScanCellOccupied(candidatePosition, occupiedRects)) continue;
      const matchingEntry = findPhysicallyFittingEntry(remainingEntries, candidatePosition, widthThreshold, occupiedRects);
      if (!matchingEntry) continue;
      positions[matchingEntry.widgetId] = candidatePosition;
      occupiedRects.push(createRect(matchingEntry.widgetId, candidatePosition, matchingEntry.size));
      remainingEntries.splice(remainingEntries.indexOf(matchingEntry), 1);
    }
    row += 1;
  }
  return positions;
}

function buildOccupiedRects(widgetPositions: Record<string, WidgetPosition> = {}, widgetSizes: Record<string, unknown> = {}, offset = { col: 0, row: 0 }): Rect[] {
  return Object.entries(widgetPositions || {}).map(([widgetId, position]) =>
    createRect(widgetId, { col: position.col - offset.col, row: position.row - offset.row }, normalizeWidgetSize(widgetSizes?.[widgetId], DEFAULT_WIDGET_SIZE)));
}

function computePackedBounds(positions: Record<string, WidgetPosition>, sizes: Record<string, unknown>): { minCol: number; maxCol: number; minRow: number; maxRow: number; width: number; height: number } {
  const bounds = { maxCol: 0, maxRow: 0, minCol: 0, minRow: 0 };
  let hasPositions = false;
  Object.entries(positions || {}).forEach(([widgetId, position]) => {
    const size = normalizeWidgetSize(sizes?.[widgetId], DEFAULT_WIDGET_SIZE);
    const right = position.col + size.cols;
    const bottom = position.row + size.rows;
    if (!hasPositions) {
      bounds.minCol = position.col; bounds.maxCol = right; bounds.minRow = position.row; bounds.maxRow = bottom;
      hasPositions = true; return;
    }
    bounds.minCol = Math.min(bounds.minCol, position.col);
    bounds.maxCol = Math.max(bounds.maxCol, right);
    bounds.minRow = Math.min(bounds.minRow, position.row);
    bounds.maxRow = Math.max(bounds.maxRow, bottom);
  });
  if (!hasPositions) return { height: 0, maxCol: 0, maxRow: 0, minCol: 0, minRow: 0, width: 0 };
  return { ...bounds, height: bounds.maxRow - bounds.minRow, width: bounds.maxCol - bounds.minCol };
}

function centerPackedPositions(positions: Record<string, WidgetPosition>, sizes: Record<string, unknown>): { bounds: ReturnType<typeof computePackedBounds>; positions: Record<string, WidgetPosition> } {
  const bounds = computePackedBounds(positions, sizes);
  const desiredMinCol = -Math.floor(bounds.width / 2);
  const desiredMinRow = -Math.floor(bounds.height / 2);
  const shiftCol = desiredMinCol - bounds.minCol;
  const shiftRow = desiredMinRow - bounds.minRow;
  if (shiftCol === 0 && shiftRow === 0) return { bounds, positions };
  const centeredPositions = Object.fromEntries(Object.entries(positions || {}).map(([widgetId, position]) => [widgetId, { col: position.col + shiftCol, row: position.row + shiftRow }]));
  return { bounds: computePackedBounds(centeredPositions, sizes), positions: centeredPositions };
}

export function buildCenteredFirstFitLayout(input: { viewportCols?: number; widgetIds?: string[]; widgetSizes?: Record<string, unknown> } = {}): { positions: Record<string, WidgetPosition> } {
  const { viewportCols = 0, widgetIds = [], widgetSizes = {} } = input;
  const entries = buildPackingEntries(widgetIds, widgetSizes);
  if (!entries.length) return { positions: {} };
  const widthThreshold = resolvePackingWidthThreshold(entries, viewportCols);
  const positions = buildFirstFitPackedPositions(entries, widthThreshold);
  const centeredLayout = centerPackedPositions(positions, widgetSizes);
  return { positions: centeredLayout.positions || {} };
}

export function findFirstFitWidgetPlacement(input: { existingWidgetPositions?: Record<string, WidgetPosition>; existingWidgetSizes?: Record<string, unknown>; viewportCols?: number; widgetSize?: unknown } = {}): WidgetPosition {
  const { existingWidgetPositions = {}, existingWidgetSizes = {}, viewportCols = 0, widgetSize = DEFAULT_WIDGET_SIZE } = input;
  const normalizedWidgetSize = normalizeWidgetSize(widgetSize, DEFAULT_WIDGET_SIZE);
  const normalizedExistingPositions = existingWidgetPositions && typeof existingWidgetPositions === 'object' ? existingWidgetPositions : {};
  const normalizedExistingSizes = existingWidgetSizes && typeof existingWidgetSizes === 'object' ? existingWidgetSizes : {};
  const existingBounds = computePackedBounds(normalizedExistingPositions, normalizedExistingSizes);
  const hasExistingWidgets = Object.keys(normalizedExistingPositions).length > 0;
  const originOffset = hasExistingWidgets ? { col: existingBounds.minCol, row: existingBounds.minRow } : { col: 0, row: 0 };
  const candidate: PackingEntry = { area: normalizedWidgetSize.cols * normalizedWidgetSize.rows, index: 0, size: normalizedWidgetSize, widgetId: '__candidate__' };
  const widthThreshold = resolvePackingWidthThresholdWithMode([candidate], viewportCols, false);
  const localPositions = buildFirstFitPackedPositions([candidate], widthThreshold, { occupiedRects: buildOccupiedRects(normalizedExistingPositions, normalizedExistingSizes, originOffset) });
  const localPosition = localPositions.__candidate__ || DEFAULT_WIDGET_POSITION;
  return { col: localPosition.col + originOffset.col, row: localPosition.row + originOffset.row };
}
