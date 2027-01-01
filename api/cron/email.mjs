import { processDueMessages } from '../../lib/automation.mjs';
import { secureEqual } from '../../lib/admin-auth.mjs';
import { sendJson } from '../../lib/commas.mjs';

export default async function handler(request, response) {
  if (request.method !== 'GET') return sendJson(response, 405, { error: 'Method not allowed.' });
  const expected = `Bearer ${String(process.env.CRON_SECRET || '').trim()}`;
  if (!process.env.CRON_SECRET || !secureEqual(request.headers.authorization, expected)) {
    return sendJson(response, 401, { error: 'Unauthorized.' });
  }
  return sendJson(response, 200, { ok: true, processed: await processDueMessages() });
}
