import crypto from 'node:crypto';

const COMMAS_BASE = 'https://www.fanbasis.com/public-api';
const FRONT_AMOUNT = 19;
const FRONT_SESSION_ID = String(process.env.COMMAS_FRONT_CHECKOUT_SESSION_ID || '3148981');
const COOKIE_NAME = 'ipr_session';
const MAX_SESSION_AGE = 24 * 60 * 60 * 1000;

export const products = Object.freeze({
  upsell1: { name: 'Elite Membership', amount: 99, next: '/upsell2' },
  upsell2: { name: 'Daily Earnings Limit', amount: 99, next: '/upsell3' },
  upsell3: { name: 'Faster Payouts', amount: 95, next: '/upsell4' },
  upsell4: { name: 'Monthly Income', amount: 69, next: '/upsell5' },
  upsell5: { name: 'Automated Income', amount: 67, next: '/thank-you' }
});

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const clean = value => String(value ?? '').trim();

function apiKey() {
  const value = clean(process.env.COMMAS_API_KEY);
  if (!value) throw Object.assign(new Error('Secure checkout is not configured.'), { status: 503 });
  return value;
}

function sessionSecret() {
  const value = clean(process.env.SESSION_SECRET);
  if (!value) throw Object.assign(new Error('Secure checkout is not configured.'), { status: 503 });
  return value;
}

export async function commasRequest(route, { method = 'GET', body, idempotencyKey, attempts } = {}) {
  const totalAttempts = attempts || (method === 'GET' ? 8 : idempotencyKey ? 3 : 1);
  let lastError;

  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    let response;
    let result;
    try {
      response = await fetch(`${COMMAS_BASE}${route}`, {
        method,
        headers: {
          'x-api-key': apiKey(),
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {})
        },
        body: body ? JSON.stringify(body) : undefined
      });
      result = await response.json().catch(() => ({}));
    } catch (error) {
      lastError = error;
      if (attempt === totalAttempts - 1) throw error;
      await wait(Math.min(700 + attempt * 650, 2500));
      continue;
    }

    if (response.ok) return result.data;

    lastError = Object.assign(
      new Error(result.message || `Payment service request failed (${response.status}).`),
      {
        status: response.status,
        requestId: clean(result.request_id),
        gatewayResponse: true
      }
    );
    const retryable = response.status === 429 || response.status >= 500 ||
      (method === 'GET' && (response.status === 404 || response.status === 409));
    if (!retryable || attempt === totalAttempts - 1) throw lastError;
    await wait(Math.min(700 + attempt * 650, 2500));
  }
  throw lastError;
}

const transactionId = transaction => clean(transaction?.public_transaction_id || transaction?.id);

function transactionFromList(result, supplied) {
  const transactions = result?.transactions || result?.data?.transactions || [];
  return transactions.find(item => {
    const ids = [item?.id, item?.public_transaction_id].map(clean);
    return ids.includes(supplied);
  });
}

function transactionFromDirectResult(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.transaction && typeof result.transaction === 'object') return result.transaction;
  if (Number.isFinite(Number(result.amount))) return result;
  return null;
}

export async function verifyFrontPayment(paymentId) {
  const supplied = clean(paymentId);
  if (!supplied) throw Object.assign(new Error('Missing payment confirmation.'), { status: 400 });

  let transaction;
  let lastLookupError;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const exact = await commasRequest(`/transactions/${encodeURIComponent(supplied)}`, { attempts: 1 });
      transaction = transactionFromDirectResult(exact) || transactionFromList(exact, supplied);
    } catch (error) {
      lastLookupError = error;
      if (![400, 404, 409, 429].includes(Number(error.status)) && Number(error.status) < 500) throw error;
    }

    if (!transaction) {
      try {
        const result = await commasRequest(
          `/checkout-sessions/${encodeURIComponent(FRONT_SESSION_ID)}/transactions?per_page=100`,
          { attempts: 1 }
        );
        transaction = transactionFromList(result, supplied);
      } catch (error) {
        lastLookupError = error;
        if (![404, 409, 429].includes(Number(error.status)) && Number(error.status) < 500) throw error;
      }
    }

    if (transaction) break;
    if (attempt < 9) await wait(Math.min(700 + attempt * 350, 2500));
  }

  if (!transaction) {
    throw Object.assign(
      new Error('Payment is still being confirmed. Please wait a moment and try again.'),
      { status: 409, cause: lastLookupError }
    );
  }

  const amount = Number(transaction.amount);
  if (!Number.isFinite(amount) || Math.abs(amount - FRONT_AMOUNT) > 0.001) {
    throw Object.assign(new Error('Payment confirmation did not match this offer.'), { status: 409 });
  }

  const status = clean(transaction.status || transaction.payment_status).toLowerCase();
  if (status && !['approved', 'captured', 'completed', 'paid', 'success', 'successful', 'succeeded'].includes(status)) {
    throw Object.assign(new Error('Payment has not been approved.'), { status: 409 });
  }

  const checkoutSessionId = clean(transaction.checkout_session_id || transaction.checkout_session?.id);
  if (checkoutSessionId && checkoutSessionId !== FRONT_SESSION_ID) {
    throw Object.assign(new Error('Payment confirmation did not match this offer.'), { status: 409 });
  }

  const buyer = transaction.fan || transaction.customer || {};
  const email = clean(buyer.email).toLowerCase();
  if (!email) throw Object.assign(new Error('The approved payment did not include a customer email.'), { status: 409 });

  return {
    transactionId: transactionId(transaction),
    email,
    name: clean(buyer.name),
    phone: clean(buyer.phone),
    amount,
    currency: clean(transaction.currency).toUpperCase() || 'USD',
    transactionDate: clean(transaction.transaction_date)
  };
}

export async function findPaymentProfile(email, { attempts = 8 } = {}) {
  const totalAttempts = Math.max(1, Number(attempts) || 1);
  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    const result = await commasRequest(`/customers?search=${encodeURIComponent(email)}&per_page=20`, { attempts: 1 });
    const customers = result?.customers || result?.data || [];
    const customer = customers.find(item => clean(item.email).toLowerCase() === clean(email).toLowerCase());
    if (customer) {
      const methodsResult = await commasRequest(`/customers/${encodeURIComponent(customer.id)}/payment-methods`, { attempts: 1 });
      const methods = methodsResult?.payment_methods || methodsResult?.data || [];
      const paymentMethod = methods.find(item => item.is_default) || methods[0];
      const paymentMethodId = clean(paymentMethod?.id || paymentMethod?.payment_method_uuid);
      if (paymentMethodId) return { customerId: clean(customer.id), paymentMethodId };
    }
    if (attempt < totalAttempts - 1) await wait(Math.min(900 + attempt * 450, 3000));
  }
  throw Object.assign(
    new Error('Your saved payment method is still being prepared. Please wait a moment and try again.'),
    { status: 409 }
  );
}

const sign = value => crypto.createHmac('sha256', sessionSecret()).update(value).digest('base64url');

function encodeSession(data) {
  const value = Buffer.from(JSON.stringify(data)).toString('base64url');
  return `${value}.${sign(value)}`;
}

export function readSession(request) {
  const rawCookie = clean(request.headers.cookie)
    .split(';')
    .map(value => value.trim())
    .find(value => value.startsWith(`${COOKIE_NAME}=`));
  if (!rawCookie) return null;

  const token = decodeURIComponent(rawCookie.slice(COOKIE_NAME.length + 1));
  const separator = token.lastIndexOf('.');
  if (separator < 1) return null;
  const value = token.slice(0, separator);
  const supplied = token.slice(separator + 1);
  const expected = sign(value);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return null;

  try {
    const data = JSON.parse(Buffer.from(value, 'base64url').toString());
    return Date.now() - Number(data.createdAt) < MAX_SESSION_AGE ? data : null;
  } catch {
    return null;
  }
}

export function setSession(response, data) {
  response.setHeader(
    'set-cookie',
    `${COOKIE_NAME}=${encodeURIComponent(encodeSession(data))}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=86400`
  );
}

export async function chargeUpgrade({ session, productKey }) {
  const product = products[productKey];
  if (!product) throw Object.assign(new Error('Unknown upgrade.'), { status: 400 });

  const idempotencyKey = `ipr-${crypto
    .createHash('sha256')
    .update(`${session.frontTransactionId}:${productKey}`)
    .digest('hex')
    .slice(0, 44)}`;

  let result;
  try {
    result = await commasRequest(`/customers/${encodeURIComponent(session.customerId)}/charge`, {
      method: 'POST',
      idempotencyKey,
      attempts: 4,
      body: {
        payment_method_id: session.paymentMethodId,
        amount_cents: Math.round(product.amount * 100),
        description: product.name,
        metadata: {
          offer: 'intellipay-research',
          product_id: productKey,
          front_transaction_id: session.frontTransactionId
        }
      }
    });
  } catch (error) {
    const safeMessage = clean(error.message)
      .slice(0, 300)
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
      .replace(/\b\d{6,}\b/g, '[redacted-number]');
    console.warn('commas_charge_rejected', JSON.stringify({
      product: productKey,
      status: Number(error.status) || 0,
      requestId: clean(error.requestId).slice(0, 100),
      message: safeMessage
    }));

    if (Number(error.status) === 409 && /already processed/i.test(safeMessage)) {
      return { transactionId: '', status: 'succeeded', idempotentReplay: true };
    }
    if (error.gatewayResponse && [400, 402, 403].includes(Number(error.status))) error.status = 402;
    throw error;
  }

  const status = clean(result?.status).toLowerCase();
  if (status && !['approved', 'captured', 'completed', 'paid', 'success', 'successful', 'succeeded'].includes(status)) {
    throw Object.assign(new Error('Payment was not approved.'), { status: 402 });
  }

  return {
    transactionId: clean(result?.charge_id || result?.transaction_id || result?.public_transaction_id),
    status: status || 'succeeded',
    transactionDate: clean(
      result?.transaction_date || result?.paid_at || result?.completed_at || result?.created_at
    ) || new Date().toISOString()
  };
}

export async function refundPayment({ transactionId: suppliedId, amount, idempotencyKey }) {
  const supplied = clean(suppliedId);
  const value = Number(amount);
  if (!supplied || !Number.isFinite(value) || value <= 0) {
    throw Object.assign(new Error('Invalid refund request.'), { status: 400 });
  }
  const result = await commasRequest(
    `/checkout-sessions/transactions/${encodeURIComponent(supplied)}/refund`,
    {
      method: 'POST',
      idempotencyKey,
      body: {
        amount_cents: Math.round(value * 100),
        reason: 'Customer requested refund'
      }
    }
  );
  return {
    transactionId: clean(result?.refund_id || result?.transaction_id || supplied),
    action: clean(result?.action) || 'refund'
  };
}

export async function readJson(request) {
  if (request.body && typeof request.body === 'object') return request.body;
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 100_000) throw Object.assign(new Error('Request too large.'), { status: 413 });
  }
  return raw ? JSON.parse(raw) : {};
}

export function sendJson(response, status, payload) {
  response.statusCode = status;
  response.setHeader('content-type', 'application/json; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.end(JSON.stringify(payload));
}

