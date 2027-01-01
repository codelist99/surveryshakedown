import { readFile } from 'node:fs/promises';
import { adminAuthorized } from '../../lib/admin-auth.mjs';

const dashboard = new URL('../../views/admin.html', import.meta.url);
const login = new URL('../../views/admin-login.html', import.meta.url);

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.statusCode = 405;
    response.setHeader('content-type', 'text/plain; charset=utf-8');
    return response.end('Method not allowed');
  }
  const html = await readFile(adminAuthorized(request) ? dashboard : login, 'utf8');
  response.statusCode = 200;
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('x-frame-options', 'DENY');
  response.setHeader('x-content-type-options', 'nosniff');
  return response.end(html);
}
