import {
  findPaymentProfile,
  readJson,
  sendJson,
  setSession,
  verifyFrontPayment
} from '../../lib/commas.mjs';
import { runAfterResponse } from '../../lib/background.mjs';

export default async function handler(request, response) {
  if (request.method !== 'POST') return sendJson(response, 405, { error: 'Method not allowed.' });

  try {
    const input = await readJson(request);
    const payment = await verifyFrontPayment(input.paymentId);
    let profile = { customerId: '', paymentMethodId: '' };
    try {
      profile = await findPaymentProfile(payment.email, { attempts: 1 });
    } catch (error) {
      if (Number(error.status) !== 409) throw error;
    }
    if (process.env.DATABASE_URL) {
      runAfterResponse('front_payment_record', async () => {
        const { recordFrontPayment } = await import('../../lib/admin-store.mjs');
        await recordFrontPayment({ ...payment, tracking: input.tracking || {} }, profile);
      });
    }
    setSession(response, {
      email: payment.email,
      name: payment.name,
      phone: payment.phone,
      customerId: profile.customerId,
      paymentMethodId: profile.paymentMethodId,
      frontTransactionId: payment.transactionId,
      purchased: ['front'],
      createdAt: Date.now()
    });
    return sendJson(response, 200, {
      ok: true,
      next: '/upsell1',
      profilePending: !profile.customerId || !profile.paymentMethodId
    });
  } catch (error) {
    return sendJson(response, Number(error.status) || 409, { error: error.message || 'Payment confirmation failed.' });
  }
}

