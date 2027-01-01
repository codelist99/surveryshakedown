import {
  chargeUpgrade,
  findPaymentProfile,
  products,
  readJson,
  readSession,
  sendJson,
  setSession
} from '../lib/commas.mjs';
import { runAfterResponse } from '../lib/background.mjs';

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

    let activeSession = session;
    if (!activeSession.customerId || !activeSession.paymentMethodId) {
      const profile = await findPaymentProfile(activeSession.email);
      activeSession = {
        ...activeSession,
        customerId: profile.customerId,
        paymentMethodId: profile.paymentMethodId
      };
      setSession(response, activeSession);
      if (process.env.DATABASE_URL) {
        runAfterResponse('saved_profile_record', async () => {
          const { updateSavedProfile } = await import('../lib/admin-store.mjs');
          await updateSavedProfile(activeSession);
        });
      }
    }

    const purchased = Array.isArray(activeSession.purchased) ? activeSession.purchased : ['front'];
    if (purchased.includes(productKey)) {
      return sendJson(response, 200, { ok: true, next: product.next, alreadyPurchased: true });
    }

    let payment;
    try {
      payment = await chargeUpgrade({ session: activeSession, productKey });
    } catch (error) {
      if (process.env.DATABASE_URL) {
        runAfterResponse('upgrade_failure_record', async () => {
          const store = await import('../lib/admin-store.mjs');
          const context = await store.prepareUpgrade(activeSession, productKey);
          await store.recordUpgradeFailure(context, error);
        });
      }
      throw error;
    }
    if (process.env.DATABASE_URL) {
      runAfterResponse('upgrade_success_record', async () => {
        const store = await import('../lib/admin-store.mjs');
        const context = await store.prepareUpgrade(activeSession, productKey);
        await store.recordUpgradeSuccess(context, payment);
      });
    }
    setSession(response, { ...activeSession, purchased: [...purchased, productKey] });
    return sendJson(response, 200, {
      ok: true,
      next: product.next,
      transactionId: payment.transactionId
    });
  } catch (error) {
    return sendJson(response, Number(error.status) || 402, { error: error.message || 'The upgrade could not be completed.' });
  }
}

