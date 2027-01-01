import { createHmac } from 'node:crypto';
import { many, run } from './database.mjs';

const interpolate = (text, lead) => String(text || '').replace(
  /{{\s*(first_name|last_name|email|phone)\s*}}/g,
  (_, key) => lead[key] || ''
);

const escapeHtml = value => String(value).replace(/[&<>]/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;'
}[character]));

async function sendEmail(message, lead) {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) throw new Error('Resend is not configured');
  const publicUrl = String(process.env.PUBLIC_APP_URL || 'https://getpaidresearch.dev').replace(/\/$/, '');
  const recipient = String(message.recipient).toLowerCase();
  const token = createHmac('sha256', process.env.SESSION_SECRET || process.env.CRON_SECRET || '')
    .update(recipient)
    .digest('base64url');
  const unsubscribeUrl = `${publicUrl}/api/unsubscribe?email=${encodeURIComponent(recipient)}&token=${token}`;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'content-type': 'application/json',
      ...(message.dedupe_key ? { 'idempotency-key': message.dedupe_key } : {})
    },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM,
      to: [recipient],
      subject: interpolate(message.subject, lead),
      html: `<div style="font-family:Arial,sans-serif;white-space:pre-wrap">${escapeHtml(interpolate(message.body, lead))}</div><p style="margin-top:28px;font:12px Arial,sans-serif;color:#667085"><a href="${unsubscribeUrl}">Unsubscribe</a></p>`,
      headers: {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
      }
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || `Resend HTTP ${response.status}`);
  return data.id;
}

export async function processDueMessages() {
  const due = await many(
    `SELECT m.*,l.first_name,l.last_name,l.email,l.phone,l.unsubscribed,l.email_consent
     FROM messages m JOIN leads l ON l.id=m.lead_id
     WHERE m.status='scheduled' AND m.scheduled_at<=$1
     ORDER BY m.scheduled_at LIMIT 20`,
    [new Date().toISOString()]
  );
  for (const message of due) {
    if (message.unsubscribed || !message.email_consent) {
      await run("UPDATE messages SET status='cancelled',error='Consent withdrawn' WHERE id=$1", [message.id]);
      continue;
    }
    try {
      const providerId = await sendEmail(message, message);
      await run("UPDATE messages SET status='sent',provider_id=$1,sent_at=NOW() WHERE id=$2", [providerId, message.id]);
    } catch (error) {
      await run("UPDATE messages SET status='failed',error=$1 WHERE id=$2", [String(error.message).slice(0, 500), message.id]);
    }
  }
  return due.length;
}
