import * as path from 'path';
import { readBinaryLayered } from './files';
import type { DedicatedVisionConfig } from './config';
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
// Dedicated routing (0.107.0): when the main model is text-only and the
// private Model Manager's four vision* keys are enabled, an invocation
// that has a fresh readable eligible image goes whole to the dedicated
// model instead. Planning and materialization share one image plan so
// routing, wire shape and bracket notes cannot disagree.
//
// Caps (Nell's numbers, approved with the plan): 5 MB per image — the
// same cap /api/uploads already enforces — and at most 8 images per
// call, most recent first; older or unreadable images degrade to a
// bracketed note inside their own message's text, so the model is told
// an image exists that it was not shown, never silently misled.

export const MAX_IMAGE_BYTES = 5_000_000;
export const MAX_IMAGES_PER_CALL = 8;
/** Context hygiene (0.95.0): images older than this many history
 *  messages are not re-sent — they degrade to a bracket note. */
export const VISION_MAX_AGE_MESSAGES = 12;
/** Conservative window when visionContextWindow is 0. Never inherit the
 *  main model's window: a smaller vision model must not be overflowed. */
export const VISION_DEFAULT_CONTEXT_WINDOW = 128_000;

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

export interface PlannedImage {
  msg: number;
  rel: string;
  mime: string;
  label: string;
  state: 'ready' | 'aged' | 'beyond' | 'unreadable';
  dataUrl?: string;
}

export interface ImagePlan {
  messageCount: number;
  readyCount: number;
  images: PlannedImage[];
}

/** Build the one image plan used by both route selection and wire
 *  materialization. Bytes are read once for the chosen fresh images. */
export function planImageCandidates(
  dataDir: string,
  history: ChatMessage[],
  maxAgeMessages: number = VISION_MAX_AGE_MESSAGES,
): ImagePlan {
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

  const images: PlannedImage[] = [];
  let readyCount = 0;
  for (const c of candidates) {
    if (c.msg < ageCutoff) {
      images.push({ ...c, state: 'aged' });
      continue;
    }
    if (!chosen.has(c)) {
      images.push({ ...c, state: 'beyond' });
      continue;
    }
    const buf = readBinaryLayered(dataDir, c.rel, MAX_IMAGE_BYTES);
    if (!buf) {
      images.push({ ...c, state: 'unreadable' });
      continue;
    }
    readyCount++;
    images.push({ ...c, state: 'ready', dataUrl: `data:${c.mime};base64,${buf.toString('base64')}` });
  }
  return { messageCount: history.length, readyCount, images };
}

export function hasImageCandidates(
  dataDir: string,
  history: ChatMessage[],
  maxAgeMessages: number = VISION_MAX_AGE_MESSAGES,
): boolean {
  return planImageCandidates(dataDir, history, maxAgeMessages).readyCount > 0;
}

export function dedicatedVisionConfigured(dedicated: DedicatedVisionConfig): boolean {
  return dedicated.visionEnabled && dedicated.visionModel.trim().length > 0;
}

export function dedicatedVisionContextWindow(dedicated: DedicatedVisionConfig): number {
  return dedicated.visionContextWindow > 0 ? dedicated.visionContextWindow : VISION_DEFAULT_CONTEXT_WINDOW;
}

export function materializeMessages(
  dataDir: string,
  history: ChatMessage[],
  vision: boolean,
  maxAgeMessages: number = VISION_MAX_AGE_MESSAGES,
  suppliedPlan?: ImagePlan,
): WireMessage[] {
  if (!vision) {
    return history.map((m) => {
      const w: WireMessage = { role: m.role, content: m.content };
      if (m.tool_calls) w.tool_calls = m.tool_calls;
      if (m.tool_call_id) w.tool_call_id = m.tool_call_id;
      return w;
    });
  }

  const plan = suppliedPlan && suppliedPlan.messageCount === history.length
    ? suppliedPlan
    : planImageCandidates(dataDir, history, maxAgeMessages);

  return history.map((m, i) => {
    const mine = plan.images.filter((c) => c.msg === i);
    const w: WireMessage = { role: m.role, content: m.content };
    if (m.tool_calls) w.tool_calls = m.tool_calls;
    if (m.tool_call_id) w.tool_call_id = m.tool_call_id;
    if (!mine.length) return w;

    let text = m.content;
    const parts: WirePart[] = [];
    for (const c of mine) {
      if (c.state === 'aged') {
        text += `\n[image omitted — older than ${maxAgeMessages} messages]`;
      } else if (c.state === 'beyond') {
        text += `\n[vision: ${c.label} was not shown — beyond the per-call limit of ${MAX_IMAGES_PER_CALL} images]`;
      } else if (c.state === 'unreadable' || !c.dataUrl) {
        text += `\n[vision: ${c.label} could not be shown — the file is missing or over the 5 MB image limit]`;
      } else {
        parts.push({ type: 'image_url', image_url: { url: c.dataUrl } });
      }
    }
    w.content = parts.length ? [{ type: 'text', text }, ...parts] : text;
    return w;
  });
}

export interface CallRoute {
  kind: 'main' | 'vision';
  model: string;
  url: string;
  contextWindow: number;
  vision: boolean;
  imageCount: number;
}

export interface RouteInput {
  mainModel: string;
  mainProviderUrl: string;
  mainContextWindow: number;
  mainVision: boolean;
  dedicated: DedicatedVisionConfig;
  dataDir: string;
  history: ChatMessage[];
  maxAgeMessages: number;
}

/** Per-invocation whole-call route. Main vision wins; otherwise an
 *  image-bearing call with at least one fresh readable eligible image
 *  goes to the dedicated endpoint/model. */
export function planCallRoute(input: RouteInput, suppliedPlan?: ImagePlan): CallRoute {
  const scanNeeded = input.mainVision || dedicatedVisionConfigured(input.dedicated);
  const plan = suppliedPlan && suppliedPlan.messageCount === input.history.length
    ? suppliedPlan
    : (scanNeeded ? planImageCandidates(input.dataDir, input.history, input.maxAgeMessages) : null);
  if (input.mainVision) {
    return {
      kind: 'main', model: input.mainModel, url: input.mainProviderUrl,
      contextWindow: input.mainContextWindow, vision: true, imageCount: plan?.readyCount ?? 0,
    };
  }
  const configured = dedicatedVisionConfigured(input.dedicated);
  if (!configured || !plan || plan.readyCount <= 0) {
    return {
      kind: 'main', model: input.mainModel, url: input.mainProviderUrl,
      contextWindow: input.mainContextWindow, vision: false, imageCount: 0,
    };
  }
  return {
    kind: 'vision',
    model: input.dedicated.visionModel.trim(),
    url: input.dedicated.visionProviderUrl.trim() || input.mainProviderUrl,
    contextWindow: dedicatedVisionContextWindow(input.dedicated),
    vision: true,
    imageCount: plan.readyCount,
  };
}
