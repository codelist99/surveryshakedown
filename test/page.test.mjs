import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import completeCheckout from '../api/checkout/complete.mjs';
import purchase from '../api/purchase.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const checkoutUrl = 'https://commas.com/checkout/4Np37SA6uVCg6a';

function responseRecorder() {
  const headers = new Map();
  return {
    statusCode: 200,
    body: '',
    setHeader(name, value) { headers.set(name.toLowerCase(), value); },
    getHeader(name) { return headers.get(name.toLowerCase()); },
    end(value = '') { this.body = value; }
  };
}

test('clone retains the complete review-to-claim experience', async () => {
  const html = await readFile(resolve(root, 'index.html'), 'utf8');
  for (const marker of [
    'Get paid to watch videos.', 'Start earning money', 'id="stage"', 'id="rate"',
    'id="bonus"', 'id="claim"', 'class="buy-sec"', 'id="tm"'
  ]) assert.ok(html.includes(marker), `missing ${marker}`);
});

test('front-end checkout uses only the reusable Commas checkout', async () => {
  const [html, pricing] = await Promise.all([
    readFile(resolve(root, 'index.html'), 'utf8'),
    readFile(resolve(root, 'pricing.js'), 'utf8')
  ]);
  assert.ok(html.includes(checkoutUrl));
  assert.doesNotMatch(html, /jvzoo/i);
  assert.match(html, /6ad00f179b7becf84d5c1b25/);
  assert.match(pricing, /PRICE_CFG/);
});

test('all five original upsells retain their prices and exact order', async () => {
  const offers = [
    ['upsell1', '99', '/upsell2'], ['upsell2', '99', '/upsell3'],
    ['upsell3', '95', '/upsell4'], ['upsell4', '69', '/upsell5'],
    ['upsell5', '67', '/thank-you']
  ];

  for (const [key, amount, next] of offers) {
    const html = await readFile(resolve(root, `${key}.html`), 'utf8');
    assert.ok(html.includes(`data-commas-product="${key}"`));
    assert.ok(html.includes(`data-next="${next}"`));
    assert.match(html, new RegExp(`\\$${amount}(?:\\D|$)`));
    assert.match(html, /<script src="\/funnel\.js"><\/script>/);
    assert.doesNotMatch(html, /jvzoo/i);
  }
});

test('one-click UI has no added browser confirmation popups', async () => {
  const script = await readFile(resolve(root, 'funnel.js'), 'utf8');
  assert.doesNotMatch(script, /\b(?:alert|confirm)\s*\(/);
  assert.match(script, /Processing&hellip;/);
  assert.match(script, /\/api\/purchase/);
});

test('all local scripts, policies, upsells and confirmation page exist', async () => {
  const files = [
    'pricing.js', 'ads.js', 'funnel.js', 'compliance.html', 'privacy.html', 'terms.html',
    'ftc-disclaimer.html', 'refund.html', 'support.html', 'upsell1.html', 'upsell2.html',
    'upsell3.html', 'upsell4.html', 'upsell5.html', 'thank-you.html'
  ];
  await Promise.all(files.map(file => access(resolve(root, file))));
});

test('persistent progress and controlled reset hooks are preserved', async () => {
  const html = await readFile(resolve(root, 'index.html'), 'utf8');
  for (const key of ['ip_step', 'ip_bal', 'ip_done', 'ip_go', 'ip_geo', 'ip_ref']) assert.ok(html.includes(key));
  assert.match(html, /URLSearchParams\(location\.search\)\.has\('reset'\)/);
  assert.match(html, /URLSearchParams\(location\.search\)\.get\('reveal'\)/);
});

test('verified front payment creates a signed session and first upsell charges once', async t => {
  const previousFetch = global.fetch;
  const previousKey = process.env.COMMAS_API_KEY;
  const previousSecret = process.env.SESSION_SECRET;
  process.env.COMMAS_API_KEY = 'test-key';
  process.env.SESSION_SECRET = 'test-session-secret-with-enough-entropy';
  t.after(() => {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.COMMAS_API_KEY; else process.env.COMMAS_API_KEY = previousKey;
    if (previousSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previousSecret;
  });

  const requests = [];
  global.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    const body = String(url).includes('/transactions')
      ? { data: { transactions: [{
          id: 'front-payment-1', amount: 19,
          product: { title: 'IntelliPay Research Panel Access' },
          fan: { email: 'buyer@example.com', name: 'Test Buyer', phone: '15555550100' }
        }] } }
      : String(url).includes('/payment-methods')
        ? { data: { payment_methods: [{ id: 'payment-method-1', is_default: true }] } }
        : String(url).includes('/customers?')
          ? { data: { customers: [{ id: 'customer-1', email: 'buyer@example.com' }] } }
          : { data: { status: 'succeeded', transaction_id: 'upgrade-payment-1' } };
    return { ok: true, status: 200, json: async () => body };
  };

  const completeResponse = responseRecorder();
  await completeCheckout({ method: 'POST', headers: {}, body: { paymentId: 'front-payment-1' } }, completeResponse);
  assert.equal(completeResponse.statusCode, 200);
  const cookie = completeResponse.getHeader('set-cookie');
  assert.match(cookie, /^ipr_session=/);
  assert.match(cookie, /HttpOnly/);

  const purchaseResponse = responseRecorder();
  await purchase({ method: 'POST', headers: { cookie }, body: { product: 'upsell1' } }, purchaseResponse);
  assert.equal(purchaseResponse.statusCode, 200);
  assert.equal(JSON.parse(purchaseResponse.body).next, '/upsell2');

  const charge = requests.find(item => item.url.endsWith('/customers/customer-1/charge'));
  assert.ok(charge, 'saved payment profile was charged');
  assert.equal(JSON.parse(charge.options.body).amount_cents, 9900);
  assert.match(charge.options.headers['idempotency-key'], /^ipr-/);

  const repeatedResponse = responseRecorder();
  const updatedCookie = purchaseResponse.getHeader('set-cookie');
  const beforeRepeat = requests.length;
  await purchase({ method: 'POST', headers: { cookie: updatedCookie }, body: { product: 'upsell1' } }, repeatedResponse);
  assert.equal(repeatedResponse.statusCode, 200);
  assert.equal(JSON.parse(repeatedResponse.body).alreadyPurchased, true);
  assert.equal(requests.length, beforeRepeat, 'repeat response did not create another charge');
});

test('an upsell cannot charge without a verified checkout session', async () => {
  process.env.SESSION_SECRET ||= 'test-session-secret-with-enough-entropy';
  const response = responseRecorder();
  await purchase({ method: 'POST', headers: {}, body: { product: 'upsell1' } }, response);
  assert.equal(response.statusCode, 401);
});

test('all five one-click products charge once and advance in order', async t => {
  const previousFetch = global.fetch;
  const previousKey = process.env.COMMAS_API_KEY;
  const previousSecret = process.env.SESSION_SECRET;
  process.env.COMMAS_API_KEY = 'test-key';
  process.env.SESSION_SECRET = 'test-session-secret-with-enough-entropy';
  t.after(() => {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.COMMAS_API_KEY; else process.env.COMMAS_API_KEY = previousKey;
    if (previousSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previousSecret;
  });

  const chargeAmounts = [];
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    const body = target.includes('/transactions')
      ? { data: { transactions: [{
          id: 'front-payment-all', amount: 19,
          fan: { email: 'all@example.com', name: 'All Offers' }
        }] } }
      : target.includes('/payment-methods')
        ? { data: { payment_methods: [{ id: 'payment-method-all', is_default: true }] } }
        : target.includes('/customers?')
          ? { data: { customers: [{ id: 'customer-all', email: 'all@example.com' }] } }
          : (() => {
              chargeAmounts.push(JSON.parse(options.body).amount_cents);
              return { data: { status: 'succeeded', transaction_id: `upgrade-${chargeAmounts.length}` } };
            })();
    return { ok: true, status: 200, json: async () => body };
  };

  const completeResponse = responseRecorder();
  await completeCheckout({ method: 'POST', headers: {}, body: { paymentId: 'front-payment-all' } }, completeResponse);
  let cookie = completeResponse.getHeader('set-cookie');
  const sequence = [
    ['upsell1', '/upsell2'], ['upsell2', '/upsell3'], ['upsell3', '/upsell4'],
    ['upsell4', '/upsell5'], ['upsell5', '/thank-you']
  ];

  for (const [product, next] of sequence) {
    const response = responseRecorder();
    await purchase({ method: 'POST', headers: { cookie }, body: { product } }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(JSON.parse(response.body).next, next);
    cookie = response.getHeader('set-cookie');
  }
  assert.deepEqual(chargeAmounts, [9900, 9900, 9500, 6900, 6700]);
});

test('a Commas 400 charge rejection is attempted once and returned as a payment decline', async t => {
  const previousFetch = global.fetch;
  const previousKey = process.env.COMMAS_API_KEY;
  const previousSecret = process.env.SESSION_SECRET;
  const previousWarn = console.warn;
  process.env.COMMAS_API_KEY = 'test-key';
  process.env.SESSION_SECRET = 'test-session-secret-with-enough-entropy';
  console.warn = () => {};
  t.after(() => {
    global.fetch = previousFetch;
    console.warn = previousWarn;
    if (previousKey === undefined) delete process.env.COMMAS_API_KEY; else process.env.COMMAS_API_KEY = previousKey;
    if (previousSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previousSecret;
  });

  let chargeCalls = 0;
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes('/transactions')) return {
      ok: true, status: 200,
      json: async () => ({ data: { transactions: [{ id: 'front-decline', amount: 19, fan: { email: 'decline@example.com' } }] } })
    };
    if (target.includes('/customers?')) return {
      ok: true, status: 200,
      json: async () => ({ data: { customers: [{ id: 'customer-decline', email: 'decline@example.com' }] } })
    };
    if (target.includes('/payment-methods')) return {
      ok: true, status: 200,
      json: async () => ({ data: { payment_methods: [{ id: 'method-decline', is_default: true }] } })
    };
    chargeCalls += 1;
    assert.equal(JSON.parse(options.body).amount_cents, 9900);
    return {
      ok: false,
      status: 400,
      json: async () => ({ status: 'error', message: 'The card was declined.', request_id: 'safe-request-id' })
    };
  };

  const completeResponse = responseRecorder();
  await completeCheckout({ method: 'POST', headers: {}, body: { paymentId: 'front-decline' } }, completeResponse);
  const response = responseRecorder();
  await purchase({
    method: 'POST',
    headers: { cookie: completeResponse.getHeader('set-cookie') },
    body: { product: 'upsell1' }
  }, response);
  assert.equal(response.statusCode, 402);
  assert.equal(JSON.parse(response.body).error, 'The card was declined.');
  assert.equal(chargeCalls, 1);
});

test('an idempotency replay advances without charging twice', async t => {
  const previousFetch = global.fetch;
  const previousKey = process.env.COMMAS_API_KEY;
  const previousSecret = process.env.SESSION_SECRET;
  const previousWarn = console.warn;
  process.env.COMMAS_API_KEY = 'test-key';
  process.env.SESSION_SECRET = 'test-session-secret-with-enough-entropy';
  console.warn = () => {};
  t.after(() => {
    global.fetch = previousFetch;
    console.warn = previousWarn;
    if (previousKey === undefined) delete process.env.COMMAS_API_KEY; else process.env.COMMAS_API_KEY = previousKey;
    if (previousSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previousSecret;
  });

  let chargeCalls = 0;
  global.fetch = async url => {
    const target = String(url);
    if (target.includes('/transactions')) return {
      ok: true, status: 200,
      json: async () => ({ data: { transactions: [{ id: 'front-replay', amount: 19, fan: { email: 'replay@example.com' } }] } })
    };
    if (target.includes('/customers?')) return {
      ok: true, status: 200,
      json: async () => ({ data: { customers: [{ id: 'customer-replay', email: 'replay@example.com' }] } })
    };
    if (target.includes('/payment-methods')) return {
      ok: true, status: 200,
      json: async () => ({ data: { payment_methods: [{ id: 'method-replay', is_default: true }] } })
    };
    chargeCalls += 1;
    return {
      ok: false,
      status: 409,
      json: async () => ({ status: 'error', message: 'This charge request was already processed.', request_id: 'replay-request-id' })
    };
  };

  const completeResponse = responseRecorder();
  await completeCheckout({ method: 'POST', headers: {}, body: { paymentId: 'front-replay' } }, completeResponse);
  const response = responseRecorder();
  await purchase({
    method: 'POST',
    headers: { cookie: completeResponse.getHeader('set-cookie') },
    body: { product: 'upsell1' }
  }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).next, '/upsell2');
  assert.equal(chargeCalls, 1);
});

test('exact transaction verification does not wait for the checkout-session list', async t => {
  const previousFetch = global.fetch;
  const previousKey = process.env.COMMAS_API_KEY;
  const previousSecret = process.env.SESSION_SECRET;
  process.env.COMMAS_API_KEY = 'test-key';
  process.env.SESSION_SECRET = 'test-session-secret-with-enough-entropy';
  t.after(() => {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.COMMAS_API_KEY; else process.env.COMMAS_API_KEY = previousKey;
    if (previousSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previousSecret;
  });

  let listCalls = 0;
  global.fetch = async url => {
    const target = String(url);
    if (target.endsWith('/transactions/ORD-exact-front')) return {
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          id: 'internal-exact-front',
          public_transaction_id: 'ORD-exact-front',
          amount: 19,
          status: 'succeeded',
          fan: { email: 'exact@example.com', name: 'Exact Buyer' }
        }
      })
    };
    if (target.includes('/checkout-sessions/')) {
      listCalls += 1;
      return { ok: true, status: 200, json: async () => ({ data: { transactions: [] } }) };
    }
    if (target.includes('/customers?')) return {
      ok: true,
      status: 200,
      json: async () => ({ data: { customers: [{ id: 'customer-exact', email: 'exact@example.com' }] } })
    };
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: { payment_methods: [{ id: 'method-exact', is_default: true }] } })
    };
  };

  const response = responseRecorder();
  await completeCheckout({ method: 'POST', headers: {}, body: { paymentId: 'ORD-exact-front' } }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).profilePending, false);
  assert.equal(listCalls, 0);
  assert.match(response.getHeader('set-cookie'), /^ipr_session=/);
});

test('legacy public transaction IDs still fall back to the checkout-session list', async t => {
  const previousFetch = global.fetch;
  const previousKey = process.env.COMMAS_API_KEY;
  const previousSecret = process.env.SESSION_SECRET;
  process.env.COMMAS_API_KEY = 'test-key';
  process.env.SESSION_SECRET = 'test-session-secret-with-enough-entropy';
  t.after(() => {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.COMMAS_API_KEY; else process.env.COMMAS_API_KEY = previousKey;
    if (previousSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previousSecret;
  });

  global.fetch = async url => {
    const target = String(url);
    if (target.endsWith('/transactions/ORD-list-only')) return {
      ok: false,
      status: 404,
      json: async () => ({ message: 'Not found' })
    };
    if (target.includes('/checkout-sessions/')) return {
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          transactions: [{
            id: 'internal-list-only',
            public_transaction_id: 'ORD-list-only',
            amount: 19,
            status: 'succeeded',
            fan: { email: 'list@example.com', name: 'List Buyer' }
          }]
        }
      })
    };
    if (target.includes('/customers?')) return {
      ok: true,
      status: 200,
      json: async () => ({ data: { customers: [{ id: 'customer-list', email: 'list@example.com' }] } })
    };
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: { payment_methods: [{ id: 'method-list', is_default: true }] } })
    };
  };

  const response = responseRecorder();
  await completeCheckout({ method: 'POST', headers: {}, body: { paymentId: 'ORD-list-only' } }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).profilePending, false);
});

test('a pending Commas profile no longer blocks the funnel and is recovered on the upsell', async t => {
  const previousFetch = global.fetch;
  const previousKey = process.env.COMMAS_API_KEY;
  const previousSecret = process.env.SESSION_SECRET;
  process.env.COMMAS_API_KEY = 'test-key';
  process.env.SESSION_SECRET = 'test-session-secret-with-enough-entropy';
  t.after(() => {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.COMMAS_API_KEY; else process.env.COMMAS_API_KEY = previousKey;
    if (previousSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previousSecret;
  });

  let profileReady = false;
  let chargeCalls = 0;
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith('/transactions/ORD-profile-pending')) return {
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          id: 'internal-profile-pending',
          public_transaction_id: 'ORD-profile-pending',
          amount: 19,
          status: 'succeeded',
          fan: { email: 'pending@example.com', name: 'Pending Buyer' }
        }
      })
    };
    if (target.includes('/customers?')) return {
      ok: true,
      status: 200,
      json: async () => ({
        data: { customers: profileReady ? [{ id: 'customer-pending', email: 'pending@example.com' }] : [] }
      })
    };
    if (target.includes('/payment-methods')) return {
      ok: true,
      status: 200,
      json: async () => ({ data: { payment_methods: [{ id: 'method-pending', is_default: true }] } })
    };
    chargeCalls += 1;
    assert.equal(JSON.parse(options.body).payment_method_id, 'method-pending');
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: { status: 'succeeded', transaction_id: 'upgrade-after-recovery' } })
    };
  };

  const completeResponse = responseRecorder();
  await completeCheckout({
    method: 'POST',
    headers: {},
    body: { paymentId: 'ORD-profile-pending' }
  }, completeResponse);
  assert.equal(completeResponse.statusCode, 200);
  assert.equal(JSON.parse(completeResponse.body).profilePending, true);

  profileReady = true;
  const purchaseResponse = responseRecorder();
  await purchase({
    method: 'POST',
    headers: { cookie: completeResponse.getHeader('set-cookie') },
    body: { product: 'upsell1' }
  }, purchaseResponse);
  assert.equal(purchaseResponse.statusCode, 200);
  assert.equal(JSON.parse(purchaseResponse.body).next, '/upsell2');
  assert.equal(chargeCalls, 1);
  assert.match(purchaseResponse.getHeader('set-cookie'), /^ipr_session=/);
});
