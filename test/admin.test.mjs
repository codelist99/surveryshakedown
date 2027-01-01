import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  adminAuthorized,
  adminPinValid,
  setAdminCookie
} from '../lib/admin-auth.mjs';

test('admin PIN creates a signed protected session cookie', () => {
  const previousSecret = process.env.SESSION_SECRET;
  const previousPin = process.env.ADMIN_PIN;
  process.env.SESSION_SECRET = 'admin-test-secret';
  process.env.ADMIN_PIN = '67';
  try {
    let cookie = '';
    setAdminCookie({ setHeader: (name, value) => {
      assert.equal(name, 'set-cookie');
      cookie = value;
    } });
    assert.equal(adminPinValid('67'), true);
    assert.equal(adminPinValid('68'), false);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Strict/);
    assert.equal(adminAuthorized({ headers: { cookie: cookie.split(';')[0] } }), true);
    assert.equal(adminAuthorized({ headers: { cookie: 'ipr_admin=invalid' } }), false);
  } finally {
    if (previousSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSecret;
    if (previousPin === undefined) delete process.env.ADMIN_PIN;
    else process.env.ADMIN_PIN = previousPin;
  }
});

test('standard Survey admin stays branded for IntelliPay and Commas', async () => {
  const [html, admin, email, routes] = await Promise.all([
    readFile(new URL('../views/admin.html', import.meta.url), 'utf8'),
    readFile(new URL('../assets/admin.js', import.meta.url), 'utf8'),
    readFile(new URL('../assets/email-center.js', import.meta.url), 'utf8'),
    readFile(new URL('../vercel.json', import.meta.url), 'utf8')
  ]);
  assert.match(html, /IntelliPay Research Campaign Command/);
  assert.match(admin, /through Commas/);
  assert.doesNotMatch(`${html}\n${admin}\n${email}`, /CashTap|Rich Janitor|through NMI|Step 2 webinar/);
  assert.doesNotMatch(`${admin}\n${email}`, /Ã|â|Â/);
  assert.match(routes, /\/admin\/\?/);
  assert.match(routes, /\/api\/unsubscribe/);
});

test('admin persistence cannot run migrations or precede an upsell charge', async () => {
  const [database, purchase] = await Promise.all([
    readFile(new URL('../lib/database.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../api/purchase.mjs', import.meta.url), 'utf8')
  ]);
  assert.match(database, /export const ready = Promise\.resolve\(\)/);
  assert.ok(purchase.indexOf('payment = await chargeUpgrade') < purchase.indexOf("runAfterResponse('upgrade_success_record'"));
});
