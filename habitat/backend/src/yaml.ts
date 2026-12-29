// A small YAML subset parser for module.yaml — the backend is stdlib-only
// at runtime, and the manifest format is deliberately thin (Phase 2B plan
// D-2B-2), so the subset is the format's contract, documented in the
// authoring skill:
//   - `key: value` scalars (bare, 'single', "double" quoted; numbers,
//     booleans, null are typed)
//   - nested maps by indentation
//   - lists: `- item` scalars, or `- key: value` maps continued by
//     deeper-indented lines
//   - inline JSON for a value that starts with { or [ on one line
//     (tool parameter schemas are written this way)
//   - # comments and blank lines
// Anything outside the subset throws a parse error naming the line — a
// manifest that can't be read is a module that doesn't load, loudly.

interface Line { indent: number; text: string; no: number }

function scalar(raw: string): unknown {
  const v = raw.trim();
  if (v.startsWith('{') || v.startsWith('[')) {
    try { return JSON.parse(v); } catch { throw new Error(`invalid inline JSON: ${v.slice(0, 40)}`); }
  }
  if (v.startsWith('"') && v.endsWith('"')) {
    try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  }
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null' || v === '~') return null;
  if (/^-?\d+$/.test(v)) return parseInt(v, 10);
  if (/^-?\d*\.\d+$/.test(v)) return parseFloat(v);
  return v;
}

function parseBlock(lines: Line[], i: number, indent: number): [unknown, number] {
  if (i >= lines.length) return [null, i];
  if (lines[i].text.startsWith('- ') || lines[i].text === '-') {
    const list: unknown[] = [];
    while (i < lines.length && lines[i].indent === indent && (lines[i].text.startsWith('- ') || lines[i].text === '-')) {
      const rest = lines[i].text === '-' ? '' : lines[i].text.slice(2);
      const itemIndent = indent + 2;
      if (rest === '') {
        const [val, ni] = parseBlock(lines, i + 1, lines[i + 1]?.indent ?? itemIndent);
        list.push(val); i = ni;
      } else if (/^[^:\s][^:]*:(\s|$)/.test(rest)) {
        // list item that opens a map: rewrite this line as a map line at itemIndent
        lines[i] = { indent: itemIndent, text: rest, no: lines[i].no };
        const [val, ni] = parseBlock(lines, i, itemIndent);
        list.push(val); i = ni;
      } else {
        list.push(scalar(rest)); i++;
      }
    }
    return [list, i];
  }
  const map: Record<string, unknown> = {};
  while (i < lines.length && lines[i].indent === indent && !lines[i].text.startsWith('- ')) {
    const line = lines[i];
    const m = /^([^:]+):(\s+(.*))?$/.exec(line.text);
    if (!m) throw new Error(`line ${line.no}: expected "key: value"`);
    const key = m[1].trim();
    const inline = m[3];
    if (inline !== undefined && inline !== '') {
      map[key] = scalar(inline); i++;
    } else if (i + 1 < lines.length && lines[i + 1].indent > indent) {
      const [val, ni] = parseBlock(lines, i + 1, lines[i + 1].indent);
      map[key] = val; i = ni;
    } else {
      map[key] = null; i++;
    }
  }
  return [map, i];
}

export function parseYaml(text: string): Record<string, unknown> {
  const lines: Line[] = [];
  const raw = text.split(/\r?\n/);
  raw.forEach((r, idx) => {
    if (/^\s*#/.test(r) || r.trim() === '') return;
    const indent = r.length - r.trimStart().length;
    lines.push({ indent, text: r.trim(), no: idx + 1 });
  });
  if (lines.length === 0) return {};
  const [val, next] = parseBlock(lines, 0, lines[0].indent);
  if (next !== lines.length) throw new Error(`line ${lines[next].no}: unexpected indentation`);
  if (typeof val !== 'object' || val === null || Array.isArray(val)) throw new Error('document must be a map');
  return val as Record<string, unknown>;
}
