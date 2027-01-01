import { createHmac } from 'node:crypto';
import { run } from '../lib/database.mjs';
import { secureEqual } from '../lib/admin-auth.mjs';
import { sendJson } from '../lib/commas.mjs';

const clean = value => String(value ?? '').trim();

export default async function handler(request, response) {
  if (!['GET', 'POST'].includes(request.method)) {
    return sendJson(response, 405, { error: 'Method not allowed.' });
  }

  const url = new URL(request.url || '/', `https://${request.headers.host || 'localhost'}`);
  const email = clean(url.searchParams.get('email')).toLowerCase();
  const supplied = clean(url.searchParams.get('token'));
  const secret = clean(process.env.SESSION_SECRET || process.env.CRON_SECRET);
  const expected = email && secret
    ? createHmac('sha256', secret).update(email).digest('base64url')
    : '';

  if (!email || !expected || !secureEqual(supplied, expected)) {
    return sendJson(response, 400, { error: 'Invalid unsubscribe link.' });
  }

  await run(
    'UPDATE leads SET unsubscribed=TRUE,email_consent=FALSE,updated_at=NOW() WHERE LOWER(email)=$1',
    [email]
  );
  if (request.method === 'POST') return sendJson(response, 200, { ok: true });

  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store'
  });
  return response.end('<!doctype html><meta name="viewport" content="width=device-width"><title>Unsubscribed</title><main style="max-width:560px;margin:12vh auto;padding:30px;font:18px Arial;text-align:center"><h1>You are unsubscribed</h1><p>You will no longer receive marketing emails from IntelliPay Research.</p></main>');
}
