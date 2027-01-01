import {
  addEvent,
  one,
  run,
  scheduleAutomations,
  upsertLead
} from './database.mjs';
import { commasRequest, products } from './commas.mjs';

export const merchantAccount = 'commas:intellipay-research';
export const catalog = Object.freeze({
  front: { name: 'IntelliPay Research Panel Access', amount: 19 },
  ...products
});

const FRONT_SESSION_ID = String(process.env.COMMAS_FRONT_CHECKOUT_SESSION_ID || '3148981');
const clean = value => String(value ?? '').trim();
const approvedStatuses = new Set(['approved', 'captured', 'completed', 'paid', 'success', 'successful', 'succeeded']);

function safeLog(operation, error) {
  const message = clean(error?.message)
    .slice(0, 250)
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
    .replace(/\b\d{6,}\b/g, '[redacted-number]');
  console.warn('survey_admin_write_failed', JSON.stringify({ operation, message }));
}

function splitName(value) {
  const parts = clean(value).split(/\s+/).filter(Boolean);
  return { firstName: parts.shift() || '', lastName: parts.join(' ') };
}

function validStamp(value) {
  return value && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : new Date().toISOString();
}

async function persistProfile(leadId, profile) {
  if (!leadId || !profile?.customerId || !profile?.paymentMethodId) return;
  await run(
    `INSERT INTO gateway_profiles(
      lead_id,gateway,customer_profile_id,payment_profile_id,created_at,updated_at
    ) VALUES($1,'commas',$2,$3,NOW(),NOW())
    ON CONFLICT(lead_id) DO UPDATE SET
      gateway='commas',customer_profile_id=EXCLUDED.customer_profile_id,
      payment_profile_id=EXCLUDED.payment_profile_id,updated_at=NOW()`,
    [leadId, profile.customerId, profile.paymentMethodId]
  );
}

async function persistFrontPayment(payment, profile = {}, { schedule = false } = {}) {
  const email = clean(payment.email).toLowerCase();
  if (!email || !payment.transactionId) return null;
  const names = splitName(payment.name);
  const stamp = validStamp(payment.transactionDate);
  const tracking = payment.tracking && typeof payment.tracking === 'object' ? payment.tracking : {};
  const { lead } = await upsertLead({
    email,
    phone: clean(payment.phone),
    first_name: names.firstName,
    last_name: names.lastName,
    source: clean(tracking.utm_source) || 'commas_checkout',
    aid: clean(tracking.aid),
    tid: clean(tracking.tid),
    utm_source: clean(tracking.utm_source),
    utm_campaign: clean(tracking.utm_campaign),
    landing_page: '/checkout'
  });
  const order = (await run(
    `INSERT INTO orders(
      lead_id,product_id,product_name,amount,currency,status,gateway,merchant_account,
      transaction_id,response_code,response_message,created_at,updated_at
    ) VALUES($1,'front',$2,$3,$4,'paid','commas',$5,$6,'succeeded','Approved',$7,$7)
    ON CONFLICT(lead_id,product_id) DO UPDATE SET
      product_name=EXCLUDED.product_name,amount=EXCLUDED.amount,currency=EXCLUDED.currency,
      status='paid',gateway='commas',merchant_account=EXCLUDED.merchant_account,
      transaction_id=EXCLUDED.transaction_id,response_code='succeeded',
      response_message='Approved',updated_at=EXCLUDED.updated_at
    RETURNING *`,
    [
      lead.id,
      catalog.front.name,
      Number(payment.amount || catalog.front.amount),
      clean(payment.currency).toUpperCase() || 'USD',
      merchantAccount,
      clean(payment.transactionId),
      stamp
    ]
  ))[0];
  await persistProfile(lead.id, profile);
  const createdSale = await addEvent(lead.id, 'sale', {
    value: Number(payment.amount || catalog.front.amount),
    currency: clean(payment.currency).toUpperCase() || 'USD',
    product_id: 'front',
    transaction_id: clean(payment.transactionId),
    metadata: { gateway: 'commas', merchant_account: merchantAccount, order_id: Number(order?.id || 0) }
  });
  if (schedule && createdSale) await scheduleAutomations(lead, 'conversion');
  return { leadId: Number(lead.id), orderId: Number(order?.id || 0) };
}

export async function recordFrontPayment(payment, profile = {}) {
  try {
    return await persistFrontPayment(payment, profile, { schedule: true });
  } catch (error) {
    safeLog('front_payment', error);
    return null;
  }
}

export async function updateSavedProfile(session) {
  try {
    const email = clean(session?.email).toLowerCase();
    if (!email || !session?.customerId || !session?.paymentMethodId) return;
    const { lead } = await upsertLead({ email, name: clean(session.name), phone: clean(session.phone), source: 'commas_checkout' });
    await persistProfile(lead.id, {
      customerId: clean(session.customerId),
      paymentMethodId: clean(session.paymentMethodId)
    });
  } catch (error) {
    safeLog('saved_profile', error);
  }
}

export async function prepareUpgrade(session, productKey) {
  try {
    const product = products[productKey];
    if (!product) return null;
    const email = clean(session?.email).toLowerCase();
    if (!email) return null;
    const names = splitName(session.name);
    const { lead } = await upsertLead({
      email,
      phone: clean(session.phone),
      first_name: names.firstName,
      last_name: names.lastName,
      source: 'commas_checkout',
      landing_page: `/${productKey}`
    });
    await persistProfile(lead.id, {
      customerId: clean(session.customerId),
      paymentMethodId: clean(session.paymentMethodId)
    });
    const order = (await run(
      `INSERT INTO orders(
        lead_id,product_id,product_name,amount,status,gateway,merchant_account,created_at,updated_at
      ) VALUES($1,$2,$3,$4,'pending','commas',$5,NOW(),NOW())
      ON CONFLICT(lead_id,product_id) DO UPDATE SET
        product_name=EXCLUDED.product_name,amount=EXCLUDED.amount,gateway='commas',
        merchant_account=EXCLUDED.merchant_account,
        status=CASE WHEN orders.status='paid' THEN 'paid' ELSE 'pending' END,
        updated_at=NOW()
      RETURNING *`,
      [lead.id, productKey, product.name, product.amount, merchantAccount]
    ))[0];
    return { leadId: Number(lead.id), orderId: Number(order.id), productKey, product };
  } catch (error) {
    safeLog('upgrade_prepare', error);
    return null;
  }
}

export async function recordUpgradeSuccess(context, payment) {
  if (!context) return;
  try {
    await run(
      `UPDATE orders SET status='paid',transaction_id=COALESCE(NULLIF($1,''),transaction_id),
       response_code=$2,response_message='Approved',updated_at=NOW()
       WHERE id=$3`,
      [clean(payment?.transactionId), clean(payment?.status) || 'succeeded', context.orderId]
    );
    await addEvent(context.leadId, 'sale', {
      value: context.product.amount,
      product_id: context.productKey,
      transaction_id: clean(payment?.transactionId),
      metadata: { gateway: 'commas', merchant_account: merchantAccount, order_id: context.orderId }
    });
  } catch (error) {
    safeLog('upgrade_success', error);
  }
}

export async function recordUpgradeFailure(context, error) {
  if (!context) return;
  try {
    const message = clean(error?.message).slice(0, 500) || 'Payment was not approved.';
    await run(
      `UPDATE orders SET status=CASE WHEN status='paid' THEN 'paid' ELSE 'declined' END,
       response_code=$1,response_message=$2,updated_at=NOW() WHERE id=$3`,
      [String(Number(error?.status) || 402), message, context.orderId]
    );
  } catch (recordError) {
    safeLog('upgrade_failure', recordError);
  }
}

let syncAt = 0;
let syncPromise;

export async function syncCommasFrontSales({ force = false } = {}) {
  if (!force && Date.now() - syncAt < 30_000) return { imported: 0, matched: 0, cached: true };
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    let imported = 0;
    let matched = 0;
    for (let page = 1; page <= 5; page += 1) {
      const result = await commasRequest(
        `/checkout-sessions/${encodeURIComponent(FRONT_SESSION_ID)}/transactions?per_page=100&page=${page}`,
        { attempts: 2 }
      );
      const transactions = result?.transactions || result?.data?.transactions || [];
      for (const transaction of transactions) {
        const amount = Number(transaction.amount);
        const status = clean(transaction.status || transaction.payment_status).toLowerCase();
        if (!Number.isFinite(amount) || Math.abs(amount - catalog.front.amount) > 0.001) continue;
        if (status && !approvedStatuses.has(status)) continue;
        const buyer = transaction.fan || transaction.customer || transaction.buyer || {};
        const transactionId = clean(transaction.public_transaction_id || transaction.id);
        const email = clean(buyer.email).toLowerCase();
        if (!transactionId || !email) continue;
        const existing = await one('SELECT id FROM orders WHERE transaction_id=$1', [transactionId]);
        await persistFrontPayment({
          transactionId,
          email,
          name: clean(buyer.name),
          phone: clean(buyer.phone),
          amount,
          currency: clean(transaction.currency).toUpperCase() || 'USD',
          transactionDate: clean(transaction.transaction_date || transaction.created_at)
        });
        if (existing) matched += 1; else imported += 1;
      }
      if (transactions.length < 100) break;
    }
    syncAt = Date.now();
    const checkedAt = new Date().toISOString();
    await run(
      `INSERT INTO sync_state(sync_key,last_success_at,status,details,updated_at)
       VALUES('commas_front_sales',$1,'ok',$2,$1)
       ON CONFLICT(sync_key) DO UPDATE SET last_success_at=EXCLUDED.last_success_at,
       status='ok',details=EXCLUDED.details,updated_at=EXCLUDED.updated_at`,
      [checkedAt, `Commas front sales synchronized; ${imported} imported, ${matched} matched`]
    );
    return { imported, matched, cached: false };
  })()
    .catch(async error => {
      safeLog('front_sync', error);
      try {
        await run(
          `INSERT INTO sync_state(sync_key,status,details,updated_at)
           VALUES('commas_front_sales','error',$1,NOW())
           ON CONFLICT(sync_key) DO UPDATE SET status='error',details=EXCLUDED.details,updated_at=NOW()`,
          [clean(error.message).slice(0, 500)]
        );
      } catch {}
      return { imported: 0, matched: 0, error: 'Synchronization failed.' };
    })
    .finally(() => { syncPromise = null; });
  return syncPromise;
}
