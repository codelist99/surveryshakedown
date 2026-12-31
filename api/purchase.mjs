import {
  chargeUpgrade,
  products,
  readJson,
  readSession,
  sendJson,
  setSession
} from '../lib/commas.mjs';

export default async function handler(request, response) {
  if (request.method !== 'POST') return sendJson(response, 405, { error: 'Method not allowed.' });

  try {
    const input = await readJson(request);
    const productKey = String(input.product || '');
    const product = products[productKey];
    if (!product) return sendJson(response, 400, { error: 'Unknown upgrade.' });

    const session = readSession(request);
    if (!session) {
      return sendJson(response, 401, {
        error: 'Your secure checkout session expired. Please complete the initial checkout again.'
      });
    }

    const purchased = Array.isArray(session.purchased) ? session.purchased : ['front'];
    if (purchased.includes(productKey)) {
      return sendJson(response, 200, { ok: true, next: product.next, alreadyPurchased: true });
    }

    const payment = await chargeUpgrade({ session, productKey });
    setSession(response, { ...session, purchased: [...purchased, productKey] });
    return sendJson(response, 200, {
      ok: true,
      next: product.next,
      transactionId: payment.transactionId
    });
  } catch (error) {
    return sendJson(response, Number(error.status) || 402, { error: error.message || 'The upgrade could not be completed.' });
  }
}

