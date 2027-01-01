import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import completeCheckout from './api/checkout/complete.mjs';
import purchase from './api/purchase.mjs';
import adminApi from './api/admin/index.mjs';
import adminPage from './api/admin/page.mjs';
import events from './api/events.mjs';
import unsubscribe from './api/unsubscribe.mjs';
import emailCron from './api/cron/email.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT || 4174);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8'
};

const apiHandlers = new Map([
  ['/api/checkout/complete', completeCheckout],
  ['/api/purchase', purchase],
  ['/api/events', events],
  ['/api/unsubscribe', unsubscribe],
  ['/api/cron/email', emailCron]
]);

const pageRoutes = new Map([
  ['/', 'index.html'],
  ['/upsell1', 'upsell1.html'],
  ['/upsell2', 'upsell2.html'],
  ['/upsell3', 'upsell3.html'],
  ['/upsell4', 'upsell4.html'],
  ['/upsell5', 'upsell5.html'],
  ['/thank-you', 'thank-you.html']
]);

createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const cleanPath = url.pathname.length > 1 ? url.pathname.replace(/\/$/, '') : url.pathname;
  if (cleanPath === '/admin') return adminPage(request, response);
  if (cleanPath.startsWith('/api/admin/')) return adminApi(request, response);
  const apiHandler = apiHandlers.get(cleanPath);
  if (apiHandler) return apiHandler(request, response);

  const requested = pageRoutes.get(cleanPath) || normalize(url.pathname).replace(/^[/\\]+/, '');
  const file = resolve(join(root, requested));
  if (!file.startsWith(resolve(root)) || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    return response.end('Not found');
  }
  response.writeHead(200, {
    'content-type': types[extname(file)] || 'application/octet-stream',
    'cache-control': 'no-store'
  });
  return createReadStream(file).pipe(response);
}).listen(port, () => console.log(`Survey panel preview: http://localhost:${port}`));
