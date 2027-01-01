import crypto from 'node:crypto';
import {
  addEvent,
  many,
  one,
  run,
  scheduleAutomations,
  upsertLead
} from './database.mjs';
import { processDueMessages } from './automation.mjs';
import { refundPayment, readJson, sendJson } from './commas.mjs';
import {
  adminAuthorized,
  adminPinValid,
  clearAdminCookie,
  setAdminCookie
} from './admin-auth.mjs';
import {
  catalog,
  merchantAccount,
  syncCommasSales
} from './admin-store.mjs';

const clean = value => String(value ?? '').trim();
const csvCell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
const orderActivityTime = `CASE WHEN o.status='paid' THEN COALESCE(o.paid_at,o.created_at) ELSE o.created_at END`;

function requestPath(request) {
  const url = new URL(request.url || '/', `https://${request.headers.host || 'localhost'}`);
  const rewritten = clean(url.searchParams.get('__route')).replace(/^\/+|\/+$/g, '');
  return { url, pathname: rewritten ? `/api/admin/${rewritten}` : url.pathname.replace(/\/$/, '') || '/' };
}

function dateRange(url) {
  const endInput = new Date(url.searchParams.get('end') || Date.now());
  const end = Number.isNaN(endInput.getTime()) ? new Date() : endInput;
  const startInput = new Date(url.searchParams.get('start') || end.getTime() - 86_400_000);
  const start = Number.isNaN(startInput.getTime()) ? new Date(end.getTime() - 86_400_000) : startInput;
  return { start: start.toISOString(), end: end.toISOString() };
}

function sendCsv(response, rows, filename) {
  const keys = rows[0] ? Object.keys(rows[0]) : [];
  const csv = `\uFEFF${[
    keys.map(csvCell).join(','),
    ...rows.map(row => keys.map(key => csvCell(row[key])).join(','))
  ].join('\r\n')}`;
  response.statusCode = 200;
  response.setHeader('content-type', 'text/csv; charset=utf-8');
  response.setHeader('content-disposition', `attachment; filename="${filename}"`);
  response.setHeader('cache-control', 'no-store');
  response.end(csv);
}

const soldQuery = `SELECT
  l.id,l.first_name,l.last_name,l.email,l.phone,
  COUNT(o.id)::int purchase_count,
  COUNT(o.id) FILTER(WHERE o.transaction_id IS NOT NULL AND o.amount>o.refunded_amount)::int refundable_count,
  COALESCE(SUM(GREATEST(0,o.amount-o.refunded_amount)) FILTER(WHERE o.transaction_id IS NOT NULL),0) refundable_amount,
  COALESCE(SUM(o.amount),0) gross_sales,
  STRING_AGG(o.product_name,', ' ORDER BY COALESCE(o.paid_at,o.created_at)) products,
  MIN(COALESCE(o.paid_at,o.created_at)) first_purchase_at,
  MAX(COALESCE(o.paid_at,o.created_at)) last_purchase_at,
  COUNT(o.id) FILTER(WHERE o.refunded_amount>0)::int refund_count,
  COALESCE(SUM(o.refunded_amount),0) refund_amount,
  COALESCE(SUM(o.amount-o.refunded_amount),0) net_sales
  FROM leads l JOIN orders o ON o.lead_id=l.id
    AND o.status='paid' AND o.gateway='commas' AND o.merchant_account='${merchantAccount}'
  GROUP BY l.id`;

async function emailCenter() {
  const [audiences, stats, campaigns, activity, video, videoSources] = await Promise.all([
    one(`SELECT
      COUNT(*) FILTER(WHERE email IS NOT NULL AND email<>'' AND email_consent=TRUE AND unsubscribed=FALSE)::int all,
      COUNT(*) FILTER(WHERE email IS NOT NULL AND email<>'' AND email_consent=TRUE AND unsubscribed=FALSE
        AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=leads.id AND o.status='paid'))::int leads,
      COUNT(*) FILTER(WHERE email IS NOT NULL AND email<>'' AND email_consent=TRUE AND unsubscribed=FALSE
        AND EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=leads.id AND o.status='paid'))::int buyers
      FROM leads`),
    one(`SELECT
      COUNT(*) FILTER(WHERE channel IN('email','transactional_email','campaign_email') AND status='scheduled')::int scheduled,
      COUNT(*) FILTER(WHERE channel IN('email','transactional_email','campaign_email') AND status='sent')::int sent,
      COUNT(*) FILTER(WHERE channel IN('email','transactional_email','campaign_email') AND status='failed')::int failed,
      COUNT(*) FILTER(WHERE delivered_at IS NOT NULL)::int delivered,
      COUNT(*) FILTER(WHERE first_opened_at IS NOT NULL)::int opened,
      COALESCE(SUM(open_count),0)::int total_opens,
      COUNT(*) FILTER(WHERE first_clicked_at IS NOT NULL)::int clicked,
      COALESCE(SUM(click_count),0)::int total_clicks,
      COUNT(*) FILTER(WHERE bounced_at IS NOT NULL)::int bounced,
      COUNT(*) FILTER(WHERE complained_at IS NOT NULL)::int complained,
      COUNT(*) FILTER(WHERE delivery_delayed_at IS NOT NULL)::int delayed,
      COUNT(*) FILTER(WHERE provider_failed_at IS NOT NULL)::int provider_failed,
      COUNT(*) FILTER(WHERE suppressed_at IS NOT NULL)::int suppressed
      FROM messages WHERE channel IN('email','transactional_email','campaign_email')`),
    many(`SELECT COALESCE(NULLIF(BTRIM(m.subject),''),NULLIF(BTRIM(a.name),''),'Untitled email') campaign,
      m.channel,COUNT(*)::int total,COUNT(*) FILTER(WHERE m.status='sent')::int sent,
      COUNT(*) FILTER(WHERE m.status='scheduled')::int scheduled,COUNT(*) FILTER(WHERE m.status='failed')::int failed,
      COUNT(*) FILTER(WHERE m.delivered_at IS NOT NULL)::int delivered,
      COUNT(*) FILTER(WHERE m.first_opened_at IS NOT NULL)::int opened,
      COUNT(*) FILTER(WHERE m.first_clicked_at IS NOT NULL)::int clicked,
      MIN(m.created_at) first_created_at,MAX(COALESCE(m.sent_at,m.created_at)) last_activity_at
      FROM messages m LEFT JOIN automations a ON a.id=m.automation_id
      WHERE m.channel IN('email','transactional_email','campaign_email')
      GROUP BY 1,m.channel ORDER BY last_activity_at DESC LIMIT 50`),
    many(`SELECT m.id,m.channel,m.recipient,m.subject,m.status,m.provider_status,m.error,m.sent_at,
      m.delivered_at,m.first_opened_at,m.last_opened_at,m.open_count,m.first_clicked_at,m.last_clicked_at,
      m.click_count,m.last_clicked_url,m.bounced_at,m.complained_at,m.provider_failed_at,m.suppressed_at,
      l.first_name,l.last_name,a.name automation_name
      FROM messages m JOIN leads l ON l.id=m.lead_id LEFT JOIN automations a ON a.id=m.automation_id
      WHERE m.channel IN('email','transactional_email','campaign_email') ORDER BY m.created_at DESC LIMIT 250`),
    one(`SELECT COUNT(DISTINCT metadata->>'session_id') FILTER(WHERE type='video_unmute')::int plays,
      COUNT(DISTINCT metadata->>'session_id') FILTER(WHERE type='video_25')::int watched_25,
      COUNT(DISTINCT metadata->>'session_id') FILTER(WHERE type='video_50')::int watched_50,
      COUNT(DISTINCT metadata->>'session_id') FILTER(WHERE type='video_75')::int watched_75,
      COUNT(DISTINCT metadata->>'session_id') FILTER(WHERE type='video_100')::int completed
      FROM events`),
    many(`SELECT COALESCE(NULLIF(metadata->>'utm_content',''),'direct') source,
      COUNT(DISTINCT metadata->>'session_id') FILTER(WHERE type='video_unmute')::int plays,
      COUNT(DISTINCT metadata->>'session_id') FILTER(WHERE type='video_100')::int completed
      FROM events GROUP BY 1 ORDER BY plays DESC`)
  ]);
  return {
    configured: Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM),
    // Delivery metrics stay explicitly unconfigured until this offer has a
    // verified Resend webhook endpoint and signing secret.
    webhookConfigured: false,
    audiences, stats, campaigns, activity, activityLimit: 250, video, videoSources,
    inboxPlacement: {
      available: false,
      label: 'Not reported by email providers',
      detail: 'Delivered means the receiving mail server accepted the message; it does not reveal inbox or spam placement.'
    }
  };
}

async function report(url) {
  await syncCommasSales();
  const range = dateRange(url);
  const [periodApprovals, storedChargebacks, syncState] = await Promise.all([
    one(`SELECT COUNT(*) approvals FROM orders o WHERE status='paid' AND gateway='commas'
      AND merchant_account=$1 AND COALESCE(o.paid_at,o.created_at) >= $2
      AND COALESCE(o.paid_at,o.created_at) < $3`, [merchantAccount, range.start, range.end]),
    many(`SELECT c.* FROM chargebacks c JOIN orders o ON o.id=c.order_id
      WHERE c.status NOT IN ('won','reversed') AND o.gateway='commas' AND o.merchant_account=$1
      AND c.occurred_at >= $2 AND c.occurred_at < $3`, [merchantAccount, range.start, range.end]),
    one(`SELECT status,last_success_at,updated_at FROM sync_state WHERE sync_key='commas_sales'`)
  ]);
  const [events, leads, orders, refundTotals, spendStats, routes, devices, payments, offers, attribution, trend] = await Promise.all([
    one(`SELECT COUNT(*) FILTER(WHERE type='page_view') views,
      COUNT(DISTINCT metadata->>'session_id') FILTER(WHERE type='page_view') visitors,
      COUNT(DISTINCT metadata->>'session_id') FILTER(WHERE type='page_view' AND page='/checkout') checkout_visitors,
      COUNT(DISTINCT metadata->>'session_id') FILTER(WHERE type='page_view' AND page='/thank-you') thankyou_visitors,
      COUNT(*) FILTER(WHERE type='page_view' AND page LIKE '/upsell%') upsell_views,
      COUNT(DISTINCT metadata->>'session_id') FILTER(WHERE type='page_view' AND page LIKE '/upsell%') upsell_visitors,
      COUNT(*) FILTER(WHERE type='checkout_start') checkout_started,
      COUNT(*) FILTER(WHERE type='video_unmute') video_engaged,
      COUNT(*) FILTER(WHERE type='video_25') video_25,COUNT(*) FILTER(WHERE type='video_50') video_50,
      COUNT(*) FILTER(WHERE type='video_75') video_75,COUNT(*) FILTER(WHERE type='video_100') video_100
      FROM events WHERE created_at >= $1 AND created_at < $2`, [range.start, range.end]),
    one('SELECT COUNT(*) leads FROM leads WHERE created_at >= $1 AND created_at < $2', [range.start, range.end]),
    one(`SELECT COUNT(*) attempts,COUNT(*) FILTER(WHERE status='paid') approvals,
      COUNT(*) FILTER(WHERE status='declined') declines,COUNT(*) FILTER(WHERE status='error') errors,
      COUNT(DISTINCT lead_id) payment_people,COUNT(DISTINCT lead_id) FILTER(WHERE status='paid') buyers,
      COUNT(DISTINCT lead_id) FILTER(WHERE status='declined') declined_people,
      COALESCE(SUM(amount) FILTER(WHERE status='paid'),0) revenue
      FROM orders o WHERE gateway='commas' AND merchant_account=$1
      AND ${orderActivityTime} >= $2 AND ${orderActivityTime} < $3`,
      [merchantAccount, range.start, range.end]),
    one(`SELECT COALESCE(SUM(r.amount),0) refunds FROM refunds r JOIN orders o ON o.id=r.order_id
      WHERE r.status='succeeded' AND o.gateway='commas' AND o.merchant_account=$1
      AND r.created_at >= $2 AND r.created_at < $3`, [merchantAccount, range.start, range.end]),
    one(`SELECT COALESCE(SUM(amount),0) traffic_spend,COALESCE(SUM(clicks),0) ad_clicks,
      COALESCE(SUM(impressions),0) ad_impressions FROM traffic_spend
      WHERE spend_date >= ($1::timestamptz AT TIME ZONE 'America/Chicago')::date
      AND spend_date < CASE WHEN ($2::timestamptz AT TIME ZONE 'America/Chicago')::time=time '00:00'
        THEN ($2::timestamptz AT TIME ZONE 'America/Chicago')::date
        ELSE ($2::timestamptz AT TIME ZONE 'America/Chicago')::date+1 END`, [range.start, range.end]),
    many(`SELECT page path,COUNT(DISTINCT metadata->>'session_id')::int visitors,COUNT(*)::int views
      FROM events WHERE type='page_view' AND created_at >= $1 AND created_at < $2 GROUP BY page ORDER BY views DESC`, [range.start, range.end]),
    many(`SELECT COALESCE(metadata->>'device','Unknown') device,COUNT(DISTINCT metadata->>'session_id')::int visitors
      FROM events WHERE type='page_view' AND created_at >= $1 AND created_at < $2 GROUP BY 1`, [range.start, range.end]),
    many(`SELECT COALESCE(response_code,'—') response_code,COALESCE(response_message,'No gateway message') response,
      status,COUNT(*)::int attempts,COUNT(DISTINCT lead_id)::int people,COALESCE(SUM(amount),0) amount
      FROM orders o WHERE gateway='commas' AND merchant_account=$1
      AND ${orderActivityTime} >= $2 AND ${orderActivityTime} < $3
      GROUP BY 1,2,3 ORDER BY attempts DESC`, [merchantAccount, range.start, range.end]),
    many(`SELECT product_id offer_key,product_name,COUNT(DISTINCT lead_id)::int people,COUNT(*)::int attempts,
      COUNT(*) FILTER(WHERE status='paid')::int approvals,COUNT(*) FILTER(WHERE status='declined')::int declines,
      COALESCE(SUM(amount) FILTER(WHERE status='paid'),0) revenue
      FROM orders o WHERE gateway='commas' AND merchant_account=$1
      AND ${orderActivityTime} >= $2 AND ${orderActivityTime} < $3
      GROUP BY 1,2`, [merchantAccount, range.start, range.end]),
    many(`SELECT COALESCE(NULLIF(l.utm_source,''),l.source,'direct') source,
      COALESCE(NULLIF(l.utm_campaign,''),'—') campaign,COUNT(*)::int leads,
      COUNT(*) FILTER(WHERE EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=l.id AND o.status='paid'
        AND o.gateway='commas' AND o.merchant_account=$1))::int buyers
      FROM leads l WHERE l.created_at >= $2 AND l.created_at < $3 GROUP BY 1,2`, [merchantAccount, range.start, range.end]),
    many(`SELECT date_trunc('hour',created_at) bucket,COUNT(*) FILTER(WHERE type='page_view')::int views,
      0::int leads,0::numeric revenue FROM events WHERE created_at >= $1 AND created_at < $2 GROUP BY 1 ORDER BY 1`, [range.start, range.end])
  ]);
  const number = value => Number(value || 0);
  const chargebacks = storedChargebacks.reduce((sum, item) => sum + number(item.amount), 0);
  const summary = {
    ...Object.fromEntries(Object.entries(events || {}).map(([key, value]) => [key, number(value)])),
    leads: number(leads?.leads),
    ...Object.fromEntries(Object.entries(orders || {}).map(([key, value]) => [key, number(value)])),
    refunds: number(refundTotals?.refunds),
    chargebacks,
    chargebacks_count: storedChargebacks.length,
    chargeback_approvals: number(periodApprovals?.approvals),
    chargeback_connected: false,
    chargeback_stale: syncState?.status === 'error',
    ...Object.fromEntries(Object.entries(spendStats || {}).map(([key, value]) => [key, number(value)]))
  };
  summary.net_revenue = summary.revenue - summary.refunds - summary.chargebacks;
  summary.chargeback_rate = summary.chargeback_approvals ? +(summary.chargebacks_count / summary.chargeback_approvals * 100).toFixed(2) : 0;
  summary.approval_rate = summary.attempts ? +(summary.approvals / summary.attempts * 100).toFixed(1) : 0;
  summary.conversion = summary.visitors ? +(summary.buyers / summary.visitors * 100).toFixed(2) : 0;
  summary.lead_conversion = summary.leads ? +(summary.buyers / summary.leads * 100).toFixed(2) : 0;
  summary.aov = summary.buyers ? summary.revenue / summary.buyers : 0;
  summary.rpv = summary.visitors ? summary.revenue / summary.visitors : 0;
  summary.rpl = summary.leads ? summary.revenue / summary.leads : 0;
  return { range, summary, routes, devices, payments, offers, attribution, trend };
}

async function trafficSpend(url) {
  const range = dateRange(url);
  const [orders, refundTotal, spend, items, refundItems, chargebackItems] = await Promise.all([
    one(`SELECT COALESCE(SUM(amount),0) gross_revenue FROM orders o WHERE status='paid'
      AND gateway='commas' AND merchant_account=$1
      AND COALESCE(o.paid_at,o.created_at) >= $2 AND COALESCE(o.paid_at,o.created_at) < $3`,
      [merchantAccount, range.start, range.end]),
    one(`SELECT COALESCE(SUM(r.amount),0) refunds FROM refunds r JOIN orders o ON o.id=r.order_id
      WHERE r.status='succeeded' AND o.gateway='commas' AND o.merchant_account=$1
      AND r.created_at >= $2 AND r.created_at < $3`, [merchantAccount, range.start, range.end]),
    one(`SELECT COALESCE(SUM(amount),0) total FROM traffic_spend
      WHERE spend_date >= ($1::timestamptz AT TIME ZONE 'America/Chicago')::date
      AND spend_date < CASE WHEN ($2::timestamptz AT TIME ZONE 'America/Chicago')::time=time '00:00'
        THEN ($2::timestamptz AT TIME ZONE 'America/Chicago')::date
        ELSE ($2::timestamptz AT TIME ZONE 'America/Chicago')::date+1 END`, [range.start, range.end]),
    many(`SELECT id,spend_date,amount,clicks,impressions,source,notes,created_at FROM traffic_spend
      WHERE spend_date >= ($1::timestamptz AT TIME ZONE 'America/Chicago')::date
      AND spend_date < CASE WHEN ($2::timestamptz AT TIME ZONE 'America/Chicago')::time=time '00:00'
        THEN ($2::timestamptz AT TIME ZONE 'America/Chicago')::date
        ELSE ($2::timestamptz AT TIME ZONE 'America/Chicago')::date+1 END
      ORDER BY spend_date DESC,id DESC`, [range.start, range.end]),
    many(`SELECT r.id,r.amount,r.action,r.created_at,l.first_name,l.last_name,l.email,o.product_name
      FROM refunds r JOIN orders o ON o.id=r.order_id JOIN leads l ON l.id=r.lead_id
      WHERE r.status='succeeded' AND o.gateway='commas' AND o.merchant_account=$1
      AND r.created_at >= $2 AND r.created_at < $3 ORDER BY r.created_at DESC,r.id DESC`,
      [merchantAccount, range.start, range.end]),
    many(`SELECT c.*,l.first_name,l.last_name,l.email,o.product_name FROM chargebacks c
      JOIN orders o ON o.id=c.order_id LEFT JOIN leads l ON l.id=c.lead_id
      WHERE c.status NOT IN ('won','reversed') AND o.gateway='commas' AND o.merchant_account=$1
      AND c.occurred_at >= $2 AND c.occurred_at < $3 ORDER BY c.occurred_at DESC,c.id DESC`,
      [merchantAccount, range.start, range.end])
  ]);
  const grossRevenue = Number(orders?.gross_revenue || 0);
  const refunds = Number(refundTotal?.refunds || 0);
  const chargebacks = chargebackItems.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const totalSpend = Number(spend?.total || 0);
  return {
    grossRevenue, refunds, chargebacks, revenue: grossRevenue - refunds,
    totalSpend, profit: grossRevenue - refunds - chargebacks - totalSpend,
    items, refundItems, chargebackItems,
    refundSyncStatus: { ok: true, message: 'Commas refunds recorded by this dashboard are synchronized.' },
    mxSyncStatus: { ok: null, message: 'Chargeback feed is not connected.' }
  };
}

async function handleRefund(input) {
  if (!adminPinValid(input.pin)) throw Object.assign(new Error('Incorrect confirmation PIN'), { status: 401 });
  const orderId = Number(input.orderId);
  if (!Number.isSafeInteger(orderId) || orderId < 1) throw Object.assign(new Error('Invalid order'), { status: 400 });
  const current = await one("SELECT * FROM orders WHERE id=$1 AND status='paid'", [orderId]);
  if (!current?.transaction_id) throw Object.assign(new Error('Only approved gateway transactions can be refunded'), { status: 409 });
  const remaining = Number(current.amount) - Number(current.refunded_amount || 0);
  const requested = input.amount == null || input.amount === '' ? remaining : Number(input.amount);
  const amount = Math.round(requested * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0 || amount > remaining) {
    throw Object.assign(new Error('Invalid refund amount'), { status: 400 });
  }
  const reserved = (await run(
    `UPDATE orders SET refunded_amount=refunded_amount+$1,refund_status='processing',refund_updated_at=NOW()
     WHERE id=$2 AND status='paid' AND refund_status<>'processing' AND amount-refunded_amount >= $1 RETURNING *`,
    [amount, orderId]
  ))[0];
  if (!reserved) throw Object.assign(new Error('Refund exceeds the remaining balance or another refund is processing'), { status: 409 });
  let audit;
  try {
    audit = (await run(
      `INSERT INTO refunds(order_id,lead_id,amount,status,original_transaction_id,created_at,updated_at)
       VALUES($1,$2,$3,'processing',$4,NOW(),NOW()) RETURNING *`,
      [orderId, reserved.lead_id, amount, reserved.transaction_id]
    ))[0];
  } catch (error) {
    await run(`UPDATE orders SET refunded_amount=GREATEST(0,refunded_amount-$1),
      refund_status=CASE WHEN refunded_amount-$1<=0 THEN '' ELSE 'partially_refunded' END,
      refund_updated_at=NOW() WHERE id=$2`, [amount, orderId]);
    throw error;
  }
  let result;
  try {
    result = await refundPayment({
      transactionId: reserved.transaction_id,
      amount,
      idempotencyKey: `IPR-R-${audit.id}`
    });
  } catch (error) {
    await run("UPDATE refunds SET status='failed',response_message=$1,updated_at=NOW() WHERE id=$2", [String(error.message).slice(0, 500), audit.id]);
    await run(`UPDATE orders SET refunded_amount=GREATEST(0,refunded_amount-$1),
      refund_status=CASE WHEN refunded_amount-$1<=0 THEN '' ELSE 'partially_refunded' END,
      refund_updated_at=NOW() WHERE id=$2`, [amount, orderId]);
    throw Object.assign(error, { status: Number(error.status) || 409 });
  }
  await run("UPDATE refunds SET action=$1,status='succeeded',gateway_transaction_id=$2,response_message='Refunded successfully',updated_at=NOW() WHERE id=$3", [result.action, result.transactionId, audit.id]);
  await run("UPDATE orders SET refund_status=CASE WHEN refunded_amount>=amount THEN 'refunded' ELSE 'partially_refunded' END,refund_updated_at=NOW() WHERE id=$1", [orderId]);
  await addEvent(reserved.lead_id, 'refund', {
    value: amount,
    product_id: reserved.product_id,
    transaction_id: result.transactionId,
    metadata: { gateway: 'commas', order_id: orderId, original_transaction_id: reserved.transaction_id }
  });
  return { ok: true, action: result.action, amount, transactionId: result.transactionId };
}

export async function handleAdminApi(request, response) {
  const { url, pathname } = requestPath(request);
  try {
    if (request.method === 'POST' && pathname === '/api/admin/login') {
      const input = await readJson(request);
      if (!adminPinValid(input.pin)) return sendJson(response, 401, { error: 'Incorrect PIN' });
      setAdminCookie(response);
      return sendJson(response, 200, { ok: true });
    }
    if (request.method === 'POST' && pathname === '/api/admin/logout') {
      clearAdminCookie(response);
      return sendJson(response, 200, { ok: true });
    }
    if (!adminAuthorized(request)) return sendJson(response, 401, { error: 'Admin PIN required' });

    const range = dateRange(url);
    const query = clean(url.searchParams.get('q')).slice(0, 100);
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const limit = 50;
    const offset = (page - 1) * limit;

    if (request.method === 'GET' && pathname === '/api/admin/report') {
      return sendJson(response, 200, await report(url));
    }
    if (request.method === 'POST' && pathname === '/api/admin/sync-financials') {
      const sync = await syncCommasSales({ force: true });
      return sendJson(response, 200, {
        ok: !sync.error,
        sync,
        refundSyncStatus: { ok: true, message: 'Commas refunds recorded by this dashboard are synchronized.' },
        mxSyncStatus: { ok: null, message: 'Chargeback feed is not connected.' }
      });
    }
    if (request.method === 'GET' && pathname === '/api/admin/system-audit') {
      const identity = await one('SELECT current_database() database,current_user db_user');
      const orderProducts = await many('SELECT product_id,product_name,MIN(amount) min_amount,MAX(amount) max_amount,COUNT(*)::int records FROM orders GROUP BY 1,2 ORDER BY 1,2');
      const fingerprint = crypto.createHash('sha256').update(process.env.DATABASE_URL || 'missing').digest('hex').slice(0, 16);
      return sendJson(response, 200, {
        offer: 'intellipay-research', gateway: 'commas',
        database: { ...identity, fingerprint }, catalog, orderProducts
      });
    }
    if (request.method === 'GET' && pathname === '/api/admin/email-center') {
      return sendJson(response, 200, await emailCenter());
    }
    if (request.method === 'POST' && pathname === '/api/admin/email-consent-backfill') {
      return sendJson(response, 409, { error: 'Consent backfill is disabled for this offer.' });
    }
    if (request.method === 'POST' && pathname === '/api/admin/email-send') {
      const input = await readJson(request);
      const audience = String(input.audience || 'individual');
      const subject = clean(input.subject).slice(0, 200);
      const message = clean(input.message).slice(0, 20_000);
      if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) return sendJson(response, 409, { error: 'Email provider is not configured' });
      if (!subject || !message) return sendJson(response, 400, { error: 'Subject and message are required' });
      let extra = '';
      const params = [subject, message];
      if (audience === 'individual') {
        const email = clean(input.email).toLowerCase();
        if (!email) return sendJson(response, 400, { error: 'Recipient email is required' });
        extra = 'AND LOWER(email)=$3';
        params.push(email);
      } else if (audience === 'leads') {
        extra = "AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=leads.id AND o.status='paid')";
      } else if (audience === 'buyers') {
        extra = "AND EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=leads.id AND o.status='paid')";
      } else if (audience !== 'all') {
        return sendJson(response, 400, { error: 'Invalid audience' });
      }
      const rows = await run(`INSERT INTO messages(lead_id,channel,recipient,subject,body,status,scheduled_at,created_at)
        SELECT id,'email',email,$1,$2,'scheduled',NOW(),NOW() FROM leads
        WHERE email IS NOT NULL AND email<>'' AND email_consent=TRUE AND unsubscribed=FALSE ${extra} RETURNING id`, params);
      if (!rows.length) return sendJson(response, 409, { error: 'No consented, subscribed recipients match this selection' });
      await processDueMessages();
      return sendJson(response, 201, { ok: true, queued: rows.length });
    }
    if (request.method === 'GET' && pathname === '/api/admin/orders') {
      const params = [merchantAccount, range.start, range.end, query];
      const where = `o.gateway='commas' AND o.merchant_account=$1
        AND ${orderActivityTime} >= $2 AND ${orderActivityTime} < $3
        AND ($4='' OR CONCAT_WS(' ',l.first_name,l.last_name) ILIKE '%'||$4||'%'
        OR l.email ILIKE '%'||$4||'%' OR l.phone ILIKE '%'||$4||'%')`;
      const total = Number((await one(`SELECT COUNT(*) total FROM orders o JOIN leads l ON l.id=o.lead_id WHERE ${where}`, params)).total);
      const items = await many(`SELECT o.*,l.first_name,l.last_name,l.email,l.phone FROM orders o
        JOIN leads l ON l.id=o.lead_id WHERE ${where}
        ORDER BY ${orderActivityTime} DESC LIMIT $5 OFFSET $6`,
        [...params, limit, offset]);
      return sendJson(response, 200, { items, pagination: { page, pageSize: limit, total, pages: Math.max(1, Math.ceil(total / limit)) }, range });
    }
    if (request.method === 'GET' && pathname === '/api/admin/leads') {
      const total = Number((await one(`SELECT COUNT(*) total FROM leads WHERE $1='' OR CONCAT_WS(' ',first_name,last_name)
        ILIKE '%'||$1||'%' OR email ILIKE '%'||$1||'%' OR phone ILIKE '%'||$1||'%'`, [query])).total);
      const items = await many(`SELECT *,status display_status FROM leads WHERE $1='' OR CONCAT_WS(' ',first_name,last_name)
        ILIKE '%'||$1||'%' OR email ILIKE '%'||$1||'%' OR phone ILIKE '%'||$1||'%'
        ORDER BY created_at DESC LIMIT $2 OFFSET $3`, [query, limit, offset]);
      return sendJson(response, 200, { items, pagination: { page, pageSize: limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
    }
    if (request.method === 'POST' && pathname === '/api/admin/leads') {
      const input = await readJson(request);
      const result = await upsertLead({ ...input, source: 'admin' });
      const createdOptIn = await addEvent(result.lead.id, 'opt_in', { metadata: { source: 'admin' } });
      if (createdOptIn) await scheduleAutomations(result.lead, 'opt_in');
      return sendJson(response, 201, { ok: true, id: Number(result.lead.id) });
    }
    if (request.method === 'GET' && pathname === '/api/admin/sales') {
      const filter = `($1='' OR CONCAT_WS(' ',s.first_name,s.last_name) ILIKE '%'||$1||'%'
        OR COALESCE(s.email,'') ILIKE '%'||$1||'%' OR COALESCE(s.phone,'') ILIKE '%'||$1||'%'
        OR (REGEXP_REPLACE($1,'\\D','','g')<>'' AND REGEXP_REPLACE(COALESCE(s.phone,''),'\\D','','g')
        LIKE '%'||REGEXP_REPLACE($1,'\\D','','g')||'%'))`;
      const total = Number((await one(`SELECT COUNT(*) total FROM (${soldQuery}) s WHERE ${filter}`, [query])).total);
      const items = await many(`SELECT * FROM (${soldQuery}) s WHERE ${filter} ORDER BY last_purchase_at DESC LIMIT $2 OFFSET $3`, [query, limit, offset]);
      return sendJson(response, 200, { items, pagination: { page, pageSize: limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
    }
    if (request.method === 'GET' && pathname === '/api/admin/buyer-orders') {
      const leadId = Number(url.searchParams.get('leadId'));
      if (!Number.isSafeInteger(leadId) || leadId < 1) return sendJson(response, 400, { error: 'Invalid buyer' });
      const items = await many(`SELECT id,product_name,amount,refunded_amount,refund_status,transaction_id,updated_at
        FROM orders WHERE lead_id=$1 AND status='paid' AND gateway='commas' AND merchant_account=$2
        ORDER BY updated_at DESC`, [leadId, merchantAccount]);
      return sendJson(response, 200, { items });
    }
    if (request.method === 'GET' && pathname === '/api/admin/buyer-member-stats') {
      return sendJson(response, 200, { created: false });
    }
    if (request.method === 'GET' && pathname === '/api/admin/dashboard') {
      return sendJson(response, 200, {
        automations: await many('SELECT * FROM automations ORDER BY created_at DESC'),
        messages: await many('SELECT * FROM messages ORDER BY created_at DESC LIMIT 100')
      });
    }
    if (request.method === 'POST' && pathname === '/api/admin/automations') {
      const input = await readJson(request);
      const trigger = ['opt_in', 'conversion'].includes(input.trigger_event) ? input.trigger_event : 'opt_in';
      if (!['email', 'sms'].includes(input.channel)) return sendJson(response, 400, { error: 'Invalid channel' });
      await run(`INSERT INTO automations(name,channel,delay_minutes,subject,message,enabled,trigger_event,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,NOW(),NOW())`,
        [clean(input.name), input.channel, Number(input.delay_minutes) || 0, clean(input.subject), clean(input.message), Boolean(input.enabled), trigger]);
      return sendJson(response, 201, { ok: true });
    }
    if (request.method === 'GET' && pathname === '/api/admin/traffic-spend') {
      return sendJson(response, 200, await trafficSpend(url));
    }
    if (request.method === 'POST' && pathname === '/api/admin/traffic-spend') {
      const input = await readJson(request);
      const spendDate = clean(input.spend_date);
      const amount = Math.round(Number(input.amount) * 100) / 100;
      const clicks = input.clicks === '' || input.clicks == null ? 0 : Number(input.clicks);
      const impressions = input.impressions === '' || input.impressions == null ? 0 : Number(input.impressions);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(spendDate) || Number.isNaN(Date.parse(`${spendDate}T00:00:00Z`))) return sendJson(response, 400, { error: 'Choose a valid spend date' });
      if (!Number.isFinite(amount) || amount <= 0) return sendJson(response, 400, { error: 'Enter a traffic spend greater than zero' });
      if (!Number.isSafeInteger(clicks) || clicks < 0 || !Number.isSafeInteger(impressions) || impressions < 0) return sendJson(response, 400, { error: 'Clicks and impressions must be whole numbers of zero or more' });
      const item = await one(`INSERT INTO traffic_spend(spend_date,amount,clicks,impressions,source,notes)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [spendDate, amount, clicks, impressions, clean(input.source).slice(0, 120), clean(input.notes).slice(0, 500)]);
      return sendJson(response, 201, { ok: true, item });
    }
    const spendMatch = pathname.match(/^\/api\/admin\/traffic-spend\/(\d+)$/);
    if (spendMatch && ['PUT', 'DELETE'].includes(request.method)) {
      const id = Number(spendMatch[1]);
      if (!Number.isSafeInteger(id) || id < 1) return sendJson(response, 400, { error: 'Invalid traffic spend entry' });
      if (request.method === 'DELETE') {
        const item = await one('DELETE FROM traffic_spend WHERE id=$1 RETURNING id', [id]);
        return item ? sendJson(response, 200, { ok: true, id }) : sendJson(response, 404, { error: 'Traffic spend entry not found' });
      }
      const input = await readJson(request);
      const spendDate = clean(input.spend_date);
      const amount = Math.round(Number(input.amount) * 100) / 100;
      const clicks = input.clicks === '' || input.clicks == null ? 0 : Number(input.clicks);
      const impressions = input.impressions === '' || input.impressions == null ? 0 : Number(input.impressions);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(spendDate) || Number.isNaN(Date.parse(`${spendDate}T00:00:00Z`))) return sendJson(response, 400, { error: 'Choose a valid spend date' });
      if (!Number.isFinite(amount) || amount <= 0) return sendJson(response, 400, { error: 'Enter a traffic spend greater than zero' });
      if (!Number.isSafeInteger(clicks) || clicks < 0 || !Number.isSafeInteger(impressions) || impressions < 0) return sendJson(response, 400, { error: 'Clicks and impressions must be whole numbers of zero or more' });
      const item = await one(`UPDATE traffic_spend SET spend_date=$1,amount=$2,clicks=$3,impressions=$4,
        source=$5,notes=$6 WHERE id=$7 RETURNING *`,
        [spendDate, amount, clicks, impressions, clean(input.source).slice(0, 120), clean(input.notes).slice(0, 500), id]);
      return item ? sendJson(response, 200, { ok: true, item }) : sendJson(response, 404, { error: 'Traffic spend entry not found' });
    }
    if (request.method === 'POST' && pathname === '/api/admin/refunds') {
      return sendJson(response, 200, await handleRefund(await readJson(request)));
    }
    if (request.method === 'GET' && (pathname === '/api/admin/leads/export' || pathname === '/api/admin/sales/export')) {
      const rows = pathname.endsWith('/sales/export') ? await many(soldQuery) : await many('SELECT * FROM leads ORDER BY created_at DESC');
      return sendCsv(response, rows, 'intellipay-research-export.csv');
    }
    return sendJson(response, 404, { error: 'Not found' });
  } catch (error) {
    return sendJson(response, Number(error.status) || 500, { error: error.message || 'Admin request failed.' });
  }
}
