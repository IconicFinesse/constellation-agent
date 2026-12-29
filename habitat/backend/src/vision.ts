import * as path from 'path';
import { readBinaryLayered } from './files';
import type { ChatMessage } from './prefix';
import type { WireMessage, WirePart } from './provider';

// Vision materialization (0.83.0). Storage is reference-only: history
// holds attachment records and image refs, never bytes. At call time
// this step widens stored messages into wire messages — a message
// carrying image references becomes a parts array (text first, then
// image_url parts with data URIs) when the configured model accepts
// images (cfg.vision). With vision off the wire is the history,
// untouched.
//
// Caps (Nell's numbers, approved with the plan): 5 MB per image —
// the same cap /api/uploads already enforces — and at most 8 images
// per call, most recent first; older or unreadable images degrade to
// a bracketed note inside their own message's text, so the model is
// told an image exists that it was not shown, never silently misled.

export const MAX_IMAGE_BYTES = 5_000_000;
export const MAX_IMAGES_PER_CALL = 8;
/** Context hygiene (0.95.0): images older than this many history
 *  messages are not re-sent — they degrade to a bracket note. */
export const VISION_MAX_AGE_MESSAGES = 12;

const IMAGE_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

export function imageMimeForPath(p: string): string | null {
  return IMAGE_MIMES[path.extname(p).toLowerCase()] ?? null;
}

interface Candidate {
  msg: number;
  rel: string;
  mime: string;
  label: string;
}

export function materializeMessages(dataDir: string, history: ChatMessage[], vision: boolean, maxAgeMessages: number = VISION_MAX_AGE_MESSAGES): WireMessage[] {
  if (!vision) {
    return history.map((m) => {
      const w: WireMessage = { role: m.role, content: m.content };
      if (m.tool_calls) w.tool_calls = m.tool_calls;
      if (m.tool_call_id) w.tool_call_id = m.tool_call_id;
      return w;
    });
  }

  // Every image a message wants to show, in conversation order.
  const candidates: Candidate[] = [];
  history.forEach((m, i) => {
    if (m.role === 'user' && m.attachments) {
      for (const a of m.attachments) {
        const mime = imageMimeForPath(a.path);
        if (mime) candidates.push({ msg: i, rel: a.path, mime, label: a.name });
      }
    }
    if (m.imageRef) {
      candidates.push({ msg: i, rel: m.imageRef.path, mime: m.imageRef.mime, label: m.imageRef.path });
    }
  });
  // Context hygiene (0.95.0): only images from the last maxAgeMessages
  // history messages are re-sent; older ones degrade to a note. Among the
  // fresh, the most recent MAX_IMAGES_PER_CALL win.
  const ageCutoff = maxAgeMessages > 0 ? Math.max(0, history.length - maxAgeMessages) : 0;
  const fresh = candidates.filter((c) => c.msg >= ageCutoff);
  const chosen = new Set(fresh.slice(-MAX_IMAGES_PER_CALL));

  return history.map((m, i) => {
    const mine = candidates.filter((c) => c.msg === i);
    const w: WireMessage = { role: m.role, content: m.content };
    if (m.tool_calls) w.tool_calls = m.tool_calls;
    if (m.tool_call_id) w.tool_call_id = m.tool_call_id;
    if (!mine.length) return w;

    let text = m.content;
    const parts: WirePart[] = [];
    for (const c of mine) {
      if (c.msg < ageCutoff) {
        text += `\n[image omitted — older than ${maxAgeMessages} messages]`;
        continue;
      }
      if (!chosen.has(c)) {
        text += `\n[vision: ${c.label} was not shown — beyond the per-call limit of ${MAX_IMAGES_PER_CALL} images]`;
        continue;
      }
      const buf = readBinaryLayered(dataDir, c.rel, MAX_IMAGE_BYTES);
      if (!buf) {
        text += `\n[vision: ${c.label} could not be shown — the file is missing or over the 5 MB image limit]`;
        continue;
      }
      parts.push({ type: 'image_url', image_url: { url: `data:${c.mime};base64,${buf.toString('base64')}` } });
    }
    if (parts.length) {
      w.content = [{ type: 'text', text }, ...parts];
    } else {
      w.content = text;
    }
    return w;
  });
}
