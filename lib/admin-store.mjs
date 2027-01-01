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
      transaction_id,response_code,response_message,created_at,updated_at,paid_at,funnel_id
    ) VALUES($1,'front',$2,$3,$4,'paid','commas',$5,$6,'succeeded','Approved',$7,$7,$7,$6)
    ON CONFLICT(transaction_id) DO UPDATE SET
      product_name=EXCLUDED.product_name,amount=EXCLUDED.amount,currency=EXCLUDED.currency,
      status='paid',gateway='commas',merchant_account=EXCLUDED.merchant_account,
      transaction_id=EXCLUDED.transaction_id,response_code='succeeded',
      response_message='Approved',paid_at=EXCLUDED.paid_at,funnel_id=EXCLUDED.funnel_id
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
    const funnelId = clean(session.frontTransactionId) || `legacy-${lead.id}`;
    const order = (await run(
      `INSERT INTO orders(
        lead_id,product_id,product_name,amount,status,gateway,merchant_account,
        created_at,updated_at,funnel_id
      ) VALUES($1,$2,$3,$4,'pending','commas',$5,NOW(),NOW(),$6)
      ON CONFLICT(funnel_id,product_id) WHERE funnel_id<>'' DO UPDATE SET
        product_name=EXCLUDED.product_name,amount=EXCLUDED.amount,gateway='commas',
        merchant_account=EXCLUDED.merchant_account,
        status=CASE WHEN orders.status='paid' THEN 'paid' ELSE 'pending' END,
        updated_at=NOW()
      RETURNING *`,
      [lead.id, productKey, product.name, product.amount, merchantAccount, funnelId]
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
       response_code=$2,response_message='Approved',paid_at=$3,updated_at=NOW()
       WHERE id=$4`,
      [
        clean(payment?.transactionId),
        clean(payment?.status) || 'succeeded',
        validStamp(payment?.transactionDate),
        context.orderId
      ]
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

const OFFER_KEY = 'intellipay-research';
const PAGE_SIZE = 100;
const MAX_SYNC_PAGES = 50;
const SYNC_CACHE_MS = 2 * 60 * 1000;
const productKeys = new Set(Object.keys(products));
const productsByName = new Map(
  Object.entries(products).map(([key, product]) => [product.name.toLowerCase(), key])
);
let syncAt = 0;
let syncPromise;

function transactionIdOf(transaction) {
  return clean(
    transaction?.public_transaction_id || transaction?.transaction_id ||
    transaction?.charge_id || transaction?.id
  );
}

function transactionStatusOf(transaction) {
  return clean(transaction?.status || transaction?.payment_status).toLowerCase();
}

function transactionAmountOf(transaction) {
  const amount = Number(transaction?.amount);
  if (Number.isFinite(amount)) return amount;
  const cents = Number(transaction?.amount_cents);
  return Number.isFinite(cents) ? cents / 100 : NaN;
}

function transactionDateOf(transaction) {
  const value = transaction?.transaction_date || transaction?.paid_at || transaction?.completed_at ||
    transaction?.created_at || transaction?.createdAt;
  return value && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : '';
}

function transactionLabelsOf(transaction) {
  return [
    transaction?.product?.title,
    transaction?.product?.name,
    transaction?.product?.description,
    transaction?.servicePayment?.product?.title,
    transaction?.servicePayment?.product?.name,
    transaction?.servicePayment?.description,
    transaction?.servicePayment?.title,
    transaction?.service?.title,
    transaction?.service?.name,
    transaction?.service?.description,
    transaction?.item?.title,
    transaction?.item?.name,
    transaction?.product_name,
    transaction?.description,
    transaction?.title
  ].map(clean).filter(Boolean);
}

function transactionProductKeyOf(transaction) {
  for (const label of transactionLabelsOf(transaction)) {
    const key = productsByName.get(clean(label).toLowerCase());
    if (key) return key;
  }
  return '';
}

function transactionIsFront(transaction) {
  const name = catalog.front.name.toLowerCase();
  return transactionLabelsOf(transaction).some(label => label.toLowerCase() === name);
}

function transactionBuyerOf(transaction) {
  const buyer = transaction?.fan || transaction?.customer || transaction?.buyer || transaction?.payer || {};
  return {
    id: clean(buyer.id || buyer.fan_id || transaction?.fan_id || transaction?.customer_id),
    email: clean(buyer.email || transaction?.customer_email || transaction?.email).toLowerCase(),
    name: clean(buyer.name),
    phone: clean(buyer.phone)
  };
}

function objectValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function transactionMetadata(transaction) {
  const merged = {};
  for (const value of [
    transaction?.metadata,
    transaction?.api_metadata,
    transaction?.apiMetadata,
    transaction?.payment?.metadata,
    transaction?.charge?.metadata
  ]) Object.assign(merged, objectValue(value));
  for (const [key, value] of Object.entries(transaction || {})) {
    if (key.startsWith('api_metadata__')) merged[key.slice('api_metadata__'.length)] = value;
    if (key.startsWith('metadata__')) merged[key.slice('metadata__'.length)] = value;
  }
  Object.assign(merged, objectValue(merged.data));
  return merged;
}

function transactionsFrom(result) {
  return result?.transactions || result?.data?.transactions || [];
}

function hasAnotherPage(result, transactions) {
  const pagination = result?.pagination || result?.meta?.pagination || result?.data?.pagination || {};
  if (typeof pagination.has_more === 'boolean') return pagination.has_more;
  if (typeof pagination.hasMore === 'boolean') return pagination.hasMore;
  const page = Number(pagination.current_page || pagination.page);
  const pages = Number(pagination.total_pages || pagination.pages || pagination.last_page);
  if (Number.isFinite(page) && Number.isFinite(pages)) return page < pages;
  return transactions.length === PAGE_SIZE;
}

function addFrontCohort(cohorts, buyer, front) {
  for (const key of [buyer.id && `id:${buyer.id}`, buyer.email && `email:${buyer.email}`].filter(Boolean)) {
    const entries = cohorts.get(key) || [];
    entries.push(front);
    cohorts.set(key, entries);
  }
}

function frontFromCohorts(cohorts, buyer, stamp) {
  const chargeAt = new Date(stamp).getTime();
  const candidates = [];
  for (const key of [buyer.id && `id:${buyer.id}`, buyer.email && `email:${buyer.email}`].filter(Boolean)) {
    candidates.push(...(cohorts.get(key) || []));
  }
  return candidates
    .filter(front => {
      const frontAt = new Date(front.stamp).getTime();
      return frontAt <= chargeAt + 10 * 60 * 1000 && frontAt >= chargeAt - 24 * 60 * 60 * 1000;
    })
    .sort((left, right) => new Date(right.stamp) - new Date(left.stamp))[0] || null;
}

function centralDateOf(stamp) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(stamp));
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

async function importUpsell(transaction, frontCohorts) {
  const amount = transactionAmountOf(transaction);
  const candidateAmount = Object.values(products).some(product =>
    Number.isFinite(amount) && Math.abs(amount - product.amount) <= 0.01
  );
  if (!candidateAmount) return { skipped: true, reason: 'not_candidate' };

  const transactionId = transactionIdOf(transaction);
  if (!transactionId) return { skipped: true, reason: 'missing_transaction' };

  const metadata = transactionMetadata(transaction);
  const metadataProduct = clean(metadata.product_id || metadata.productId);
  const resolvedOffer = clean(metadata.offer).toLowerCase();
  if (resolvedOffer && resolvedOffer !== OFFER_KEY) return { skipped: true, reason: 'other_offer' };

  const descriptionKey = transactionProductKeyOf(transaction);
  const productKey = resolvedOffer === OFFER_KEY && productKeys.has(metadataProduct)
    ? metadataProduct
    : descriptionKey;
  if (!productKeys.has(productKey)) return { skipped: true, reason: 'unknown_product', candidate: true };

  const product = products[productKey];
  if (Math.abs(amount - product.amount) > 0.01) {
    return { skipped: true, reason: 'amount_mismatch', candidate: true, identified: true };
  }
  const status = transactionStatusOf(transaction);
  if (status && !approvedStatuses.has(status)) {
    return { skipped: true, reason: 'not_approved', candidate: true, identified: true };
  }
  const stamp = transactionDateOf(transaction);
  if (!stamp) return { skipped: true, reason: 'missing_date', candidate: true, identified: true };

  if (await one('SELECT id FROM orders WHERE transaction_id=$1', [transactionId])) {
    return { matched: true, candidate: true, identified: true };
  }

  const frontTransactionId = clean(metadata.front_transaction_id || metadata.frontTransactionId);
  let front = frontTransactionId ? await one(
    `SELECT lead_id,transaction_id FROM orders WHERE product_id='front' AND transaction_id=$1
     AND gateway='commas' AND merchant_account=$2 LIMIT 1`,
    [frontTransactionId, merchantAccount]
  ) : null;
  const buyer = transactionBuyerOf(transaction);
  if (!front?.lead_id) front = frontFromCohorts(frontCohorts, buyer, stamp);
  if (!front?.lead_id && buyer.email) {
    front = await one(
      `SELECT o.lead_id,o.transaction_id FROM orders o JOIN leads l ON l.id=o.lead_id
       WHERE o.product_id='front' AND o.status='paid' AND o.gateway='commas'
       AND o.merchant_account=$1 AND LOWER(l.email)=$2
       AND COALESCE(o.paid_at,o.created_at) <= $3::timestamptz + INTERVAL '10 minutes'
       AND COALESCE(o.paid_at,o.created_at) >= $3::timestamptz - INTERVAL '24 hours'
       ORDER BY COALESCE(o.paid_at,o.created_at) DESC LIMIT 1`,
      [merchantAccount, buyer.email, stamp]
    );
  }
  if (!front?.lead_id) {
    return { skipped: true, reason: 'no_survey_front', candidate: true, identified: true };
  }

  const funnelId = clean(front.transactionId || front.transaction_id);
  if (!funnelId) {
    return { skipped: true, reason: 'missing_front_transaction', candidate: true, identified: true };
  }

  const existingProduct = await one(
    `SELECT id,status FROM orders WHERE funnel_id=$1 AND product_id=$2 LIMIT 1`,
    [funnelId, productKey]
  );
  if (existingProduct?.status === 'paid') {
    await run(
      `UPDATE orders SET product_name=$1,amount=$2,currency=$3,paid_at=$4 WHERE id=$5`,
      [product.name, amount, clean(transaction.currency).toUpperCase() || 'USD', stamp, existingProduct.id]
    );
    return { matched: true, candidate: true, identified: true };
  }

  const order = (await run(
    `INSERT INTO orders(
      lead_id,product_id,product_name,amount,currency,status,gateway,merchant_account,
      transaction_id,response_code,response_message,created_at,updated_at,paid_at,funnel_id
    ) VALUES($1,$2,$3,$4,$5,'paid','commas',$6,$7,'succeeded','Approved',$8,$8,$8,$9)
    ON CONFLICT(funnel_id,product_id) WHERE funnel_id<>'' DO UPDATE SET
      product_name=EXCLUDED.product_name,amount=EXCLUDED.amount,currency=EXCLUDED.currency,
      status='paid',gateway='commas',merchant_account=EXCLUDED.merchant_account,
      transaction_id=EXCLUDED.transaction_id,response_code='succeeded',
      response_message='Approved',paid_at=EXCLUDED.paid_at
    RETURNING id`,
    [
      Number(front.lead_id), productKey, product.name, amount,
      clean(transaction.currency).toUpperCase() || 'USD', merchantAccount, transactionId, stamp, funnelId
    ]
  ))[0];
  await addEvent(Number(front.lead_id), 'sale', {
    value: amount,
    currency: clean(transaction.currency).toUpperCase() || 'USD',
    product_id: productKey,
    transaction_id: transactionId,
    metadata: {
      gateway: 'commas', merchant_account: merchantAccount,
      order_id: Number(order?.id || 0), synchronized: true
    }
  });
  return { imported: true, candidate: true, identified: true };
}

async function persistentSyncIsFresh() {
  const state = await one("SELECT last_success_at FROM sync_state WHERE sync_key='commas_sales'");
  return state?.last_success_at && Date.now() - new Date(state.last_success_at).getTime() < SYNC_CACHE_MS;
}

export async function syncCommasSales({ force = false } = {}) {
  if (!force && Date.now() - syncAt < SYNC_CACHE_MS) return { imported: 0, matched: 0, cached: true };
  if (!force && await persistentSyncIsFresh()) {
    syncAt = Date.now();
    return { imported: 0, matched: 0, cached: true };
  }
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    let importedFront = 0;
    let importedUpsells = 0;
    let matched = 0;
    let scanned = 0;
    let candidateUpsells = 0;
    let identifiedUpsells = 0;
    let unlinkedUpsells = 0;
    const frontCohorts = new Map();
    const processorRevenueByDay = {};
    const linkedChargeTypes = {};
    const frontTransactionIds = new Set();

    for (let page = 1; page <= MAX_SYNC_PAGES; page += 1) {
      const result = await commasRequest(
        `/checkout-sessions/${encodeURIComponent(FRONT_SESSION_ID)}/transactions?per_page=${PAGE_SIZE}&page=${page}`,
        { attempts: 2 }
      );
      const transactions = transactionsFrom(result);
      for (const transaction of transactions) {
        const amount = transactionAmountOf(transaction);
        const status = transactionStatusOf(transaction);
        if (!Number.isFinite(amount) || Math.abs(amount - catalog.front.amount) > 0.001) continue;
        if (status && !approvedStatuses.has(status)) continue;
        const buyer = transactionBuyerOf(transaction);
        const transactionId = transactionIdOf(transaction);
        const email = buyer.email;
        const stamp = transactionDateOf(transaction);
        if (!transactionId || !email || !stamp) continue;
        frontTransactionIds.add(transactionId);
        const existing = await one('SELECT id,lead_id FROM orders WHERE transaction_id=$1', [transactionId]);
        const persisted = existing ? { leadId: Number(existing.lead_id) } : await persistFrontPayment({
          transactionId,
          email,
          name: buyer.name,
          phone: buyer.phone,
          amount,
          currency: clean(transaction.currency).toUpperCase() || 'USD',
          transactionDate: stamp
        });
        if (persisted?.leadId) addFrontCohort(frontCohorts, buyer, {
          leadId: persisted.leadId,
          transactionId,
          stamp
        });
        const day = centralDateOf(stamp);
        processorRevenueByDay[day] = Number(((processorRevenueByDay[day] || 0) + amount).toFixed(2));
        if (existing) matched += 1; else importedFront += 1;
      }
      if (!hasAnotherPage(result, transactions)) break;
    }

    for (let page = 1; page <= MAX_SYNC_PAGES; page += 1) {
      const result = await commasRequest(
        `/checkout-sessions/transactions?per_page=${PAGE_SIZE}&page=${page}`,
        { attempts: 2 }
      );
      const transactions = transactionsFrom(result);
      scanned += transactions.length;
      for (const transaction of transactions) {
        const transactionId = transactionIdOf(transaction);
        const amount = transactionAmountOf(transaction);
        const stamp = transactionDateOf(transaction);
        const status = transactionStatusOf(transaction);
        const buyer = transactionBuyerOf(transaction);
        const linkedFront = stamp ? frontFromCohorts(frontCohorts, buyer, stamp) : null;
        if (
          linkedFront && transactionId && !frontTransactionIds.has(transactionId) &&
          Number.isFinite(amount) && (!status || approvedStatuses.has(status))
        ) {
          const day = centralDateOf(stamp);
          const productKey = transactionProductKeyOf(transaction) || 'unclassified';
          const chargeKey = `${productKey}:${amount.toFixed(2)}`;
          processorRevenueByDay[day] = Number(((processorRevenueByDay[day] || 0) + amount).toFixed(2));
          linkedChargeTypes[chargeKey] = (linkedChargeTypes[chargeKey] || 0) + 1;
        }
        const linkedRepeatFront = linkedFront && !frontTransactionIds.has(transactionId) &&
          !transactionProductKeyOf(transaction);
        if (
          (transactionIsFront(transaction) || linkedRepeatFront) && transactionId && buyer.email && stamp &&
          Number.isFinite(amount) && Math.abs(amount - catalog.front.amount) <= 0.001 &&
          (!status || approvedStatuses.has(status))
        ) {
          const existing = await one('SELECT id,lead_id FROM orders WHERE transaction_id=$1', [transactionId]);
          const persisted = existing ? { leadId: Number(existing.lead_id) } : await persistFrontPayment({
            transactionId,
            email: buyer.email,
            name: buyer.name,
            phone: buyer.phone,
            amount,
            currency: clean(transaction.currency).toUpperCase() || 'USD',
            transactionDate: stamp
          });
          if (persisted?.leadId) addFrontCohort(frontCohorts, buyer, {
            leadId: persisted.leadId,
            transactionId,
            stamp
          });
          if (!existing) importedFront += 1;
          continue;
        }
        const outcome = await importUpsell(transaction, frontCohorts);
        if (outcome.candidate) candidateUpsells += 1;
        if (outcome.identified) identifiedUpsells += 1;
        if (outcome.reason === 'no_survey_front') unlinkedUpsells += 1;
        if (outcome.imported) importedUpsells += 1;
        else if (outcome.matched) matched += 1;
      }
      if (!hasAnotherPage(result, transactions)) break;
    }

    syncAt = Date.now();
    const checkedAt = new Date().toISOString();
    const imported = importedFront + importedUpsells;
    const details = `Commas sales synchronized; ${importedFront} fronts and ${importedUpsells} upsells imported, ${matched} matched, ${scanned} account transactions scanned`;
    await run(
      `INSERT INTO sync_state(sync_key,last_success_at,status,details,updated_at)
       VALUES('commas_sales',$1,'ok',$2,$1)
       ON CONFLICT(sync_key) DO UPDATE SET last_success_at=EXCLUDED.last_success_at,
       status='ok',details=EXCLUDED.details,updated_at=EXCLUDED.updated_at`,
      [checkedAt, details]
    );
    return {
      imported, importedFront, importedUpsells, matched, scanned,
      candidateUpsells, identifiedUpsells, unlinkedUpsells,
      processorRevenueByDay, linkedChargeTypes, cached: false
    };
  })()
    .catch(async error => {
      safeLog('sales_sync', error);
      try {
        await run(
          `INSERT INTO sync_state(sync_key,status,details,updated_at)
           VALUES('commas_sales','error',$1,NOW())
           ON CONFLICT(sync_key) DO UPDATE SET status='error',details=EXCLUDED.details,updated_at=NOW()`,
          [clean(error.message).slice(0, 500)]
        );
      } catch {}
      return { imported: 0, matched: 0, error: 'Synchronization failed.' };
    })
    .finally(() => { syncPromise = null; });
  return syncPromise;
}
