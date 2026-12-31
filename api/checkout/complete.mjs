import {
  findPaymentProfile,
  readJson,
  sendJson,
  setSession,
  verifyFrontPayment
} from '../../lib/commas.mjs';

export default async function handler(request, response) {
  if (request.method !== 'POST') return sendJson(response, 405, { error: 'Method not allowed.' });

  try {
    const input = await readJson(request);
    const payment = await verifyFrontPayment(input.paymentId);
    const profile = await findPaymentProfile(payment.email);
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
    return sendJson(response, 200, { ok: true, next: '/upsell1' });
  } catch (error) {
    return sendJson(response, Number(error.status) || 409, { error: error.message || 'Payment confirmation failed.' });
  }
}

