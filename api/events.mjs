import crypto from 'node:crypto';
import { addEvent } from '../lib/database.mjs';
import { readJson, sendJson } from '../lib/commas.mjs';

const allowed = new Set([
  'page_view', 'checkout_start', 'video_unmute', 'video_25', 'video_50', 'video_75', 'video_100'
]);
const clean = value => String(value ?? '').trim();

export default async function handler(request, response) {
  if (request.method !== 'POST') return sendJson(response, 405, { error: 'Method not allowed.' });
  try {
    const input = await readJson(request);
    const type = clean(input.type);
    if (!allowed.has(type)) return sendJson(response, 400, { error: 'Invalid event.' });
    const sessionId = clean(input.sessionId).slice(0, 100);
    const page = clean(input.page).slice(0, 200) || '/';
    const forwarded = clean(request.headers['x-forwarded-for']).split(',')[0];
    const ipHash = forwarded
      ? crypto.createHash('sha256').update(`${process.env.SESSION_SECRET || ''}:${forwarded}`).digest('hex').slice(0, 24)
      : '';
    await addEvent(null, type, {
      page,
      metadata: {
        session_id: sessionId,
        device: clean(input.device).slice(0, 30),
        aid: clean(input.aid).slice(0, 100),
        tid: clean(input.tid).slice(0, 100),
        utm_source: clean(input.utm_source).slice(0, 120),
        utm_campaign: clean(input.utm_campaign).slice(0, 120),
        ip_hash: ipHash
      }
    });
    return sendJson(response, 202, { ok: true });
  } catch {
    return sendJson(response, 202, { ok: true });
  }
}
