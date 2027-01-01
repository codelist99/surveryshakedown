document.addEventListener('DOMContentLoaded', () => {
  const automationTab = document.querySelector('#tab-automation');
  const metricsRoot = document.querySelector('#email-metrics-root');
  if (!automationTab || !metricsRoot) return;

  const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  })[character]);
  const count = value => Number(value || 0).toLocaleString();
  const when = value => value ? new Date(value).toLocaleString() : '—';
  const percent = (part, total) => total ? `${(Number(part || 0) / Number(total) * 100).toFixed(1)}%` : '—';

  const style = document.createElement('style');
  style.textContent = `
    .email-center{margin-bottom:18px}.email-compose{display:grid;grid-template-columns:1fr 1fr;gap:16px}
    .email-compose textarea{min-height:150px}.email-actions{display:flex;align-items:center;gap:10px}
    .email-ready{color:var(--green);font-weight:800}.email-wait{color:var(--amber);font-weight:800}
    .email-metric-grid{display:grid;grid-template-columns:repeat(4,minmax(150px,1fr));gap:12px;margin-bottom:18px}
    .email-metric{padding:16px;border:1px solid var(--line);border-radius:12px;background:#fff}
    .email-metric span,.email-metric small{display:block;color:var(--muted)}.email-metric b{display:block;font-size:27px;margin:5px 0}
    .email-metric.warn{border-color:#f5c2c7;background:#fff7f7}.email-metric.good{border-color:#b7e4c7;background:#f5fff8}
    .email-analytics-table{overflow:auto}.email-analytics-table table{min-width:1120px}.email-analytics-table small{display:block;color:var(--muted);margin-top:4px}
    .email-video-grid{display:grid;grid-template-columns:repeat(5,minmax(130px,1fr));gap:10px;margin:14px 0}
    .email-source-list{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0 20px}.email-source-list span{padding:8px 11px;border-radius:999px;background:#eef4ff;border:1px solid #c9d9f3}
    @media(max-width:900px){.email-metric-grid{grid-template-columns:repeat(2,1fr)}.email-video-grid{grid-template-columns:repeat(2,1fr)}.email-compose{grid-template-columns:1fr}}
  `;
  document.head.append(style);

  const composer = document.createElement('article');
  composer.className = 'panel email-center';
  composer.innerHTML = `
    <div class="panel-title"><div><h2>Email Center</h2><p>Send an individual message or a consent-based campaign.</p></div><b id="email-compose-provider"></b></div>
    <form id="email-send-form"><div class="email-compose"><div>
      <label>Recipients<select name="audience" id="email-audience"><option value="individual">One individual</option><option value="all">All eligible contacts</option><option value="leads">Eligible leads without a purchase</option><option value="buyers">Eligible buyers</option></select></label>
      <label id="email-recipient-label">Recipient email<input name="email" type="email" placeholder="customer@example.com"></label>
      <label>Subject<input name="subject" required placeholder="Email subject"></label>
    </div><label>Message<textarea name="message" required placeholder="Hi {{first_name}},&#10;&#10;Write your message here…"></textarea></label></div>
    <div class="email-actions"><button>Review and queue email</button><span id="email-result"></span></div></form>`;
  automationTab.insertBefore(composer, automationTab.querySelector('.grid'));

  const renderMetrics = data => {
    const stats = data.stats || {}, video = data.video || {}, campaigns = data.campaigns || [];
    const issues = Number(stats.bounced || 0) + Number(stats.complained || 0) + Number(stats.provider_failed || 0) + Number(stats.suppressed || 0);
    const activityTotal = campaigns.reduce((total, campaign) => total + Number(campaign.total || 0), 0);
    metricsRoot.innerHTML = `
      <div class="panel-title"><div><h2>IntelliPay Research email delivery and engagement</h2><p>Webhook status: <b class="${data.webhookConfigured ? 'email-ready' : 'email-wait'}">${data.webhookConfigured ? 'Connected' : 'Setup required'}</b></p></div></div>
      <div class="email-metric-grid">
        <div class="email-metric"><span>IntelliPay emails sent</span><b>${count(stats.sent)}</b><small>Accepted by Resend</small></div>
        <div class="email-metric good"><span>Delivered</span><b>${count(stats.delivered)}</b><small>${percent(stats.delivered, stats.sent)} of sent</small></div>
        <div class="email-metric"><span>Unique opens</span><b>${count(stats.opened)}</b><small>${count(stats.total_opens)} total · ${percent(stats.opened, stats.delivered)} of delivered</small></div>
        <div class="email-metric"><span>Unique clicks</span><b>${count(stats.clicked)}</b><small>${count(stats.total_clicks)} total · ${percent(stats.clicked, stats.delivered)} of delivered</small></div>
        <div class="email-metric"><span>Scheduled</span><b>${count(stats.scheduled)}</b><small>Waiting to send</small></div>
        <div class="email-metric"><span>Delayed</span><b>${count(stats.delayed)}</b><small>Temporary receiving-server delay</small></div>
        <div class="email-metric warn"><span>Bounced</span><b>${count(stats.bounced)}</b><small>${percent(stats.bounced, stats.sent)} of sent</small></div>
        <div class="email-metric warn"><span>Complaints / failures</span><b>${count(issues)}</b><small>${count(stats.complained)} complaints · ${count(stats.provider_failed)} failed · ${count(stats.suppressed)} suppressed</small></div>
      </div>
      <article class="panel email-analytics-table"><h2>Complete IntelliPay Research campaign history</h2><p>All ${count(activityTotal)} saved IntelliPay Research email records are included in these totals.</p><table><thead><tr><th>Campaign</th><th>Sent</th><th>Scheduled</th><th>Failed</th><th>Delivered</th><th>Opens</th><th>Clicks</th><th>Last activity</th></tr></thead><tbody>
        ${campaigns.map(campaign => `<tr><td><b>${escapeHtml(campaign.campaign)}</b><small>${escapeHtml(campaign.channel)}</small></td><td>${count(campaign.sent)}</td><td>${count(campaign.scheduled)}</td><td>${count(campaign.failed)}</td><td>${count(campaign.delivered)}</td><td>${count(campaign.opened)}</td><td>${count(campaign.clicked)}</td><td>${when(campaign.last_activity_at)}</td></tr>`).join('') || '<tr><td colspan="8">No campaign history yet</td></tr>'}
      </tbody></table></article>
      <article class="panel"><h2>Campaign video engagement</h2><div class="email-video-grid">
        <div class="email-metric"><span>Video starts</span><b>${count(video.plays)}</b></div>
        <div class="email-metric"><span>25% watched</span><b>${count(video.watched_25)}</b></div>
        <div class="email-metric"><span>50% watched</span><b>${count(video.watched_50)}</b></div>
        <div class="email-metric"><span>75% watched</span><b>${count(video.watched_75)}</b></div>
        <div class="email-metric"><span>Completed</span><b>${count(video.completed)}</b></div>
      </div><div class="email-source-list">${(data.videoSources || []).map(source => `<span><b>${escapeHtml(source.source)}</b>: ${count(source.plays)} starts · ${count(source.completed)} completed</span>`).join('') || '<span>No attributed video activity yet</span>'}</div></article>
      <article class="panel email-analytics-table"><h2>Recent recipient activity</h2><p>Showing the latest ${count(Math.min(Number(data.activityLimit || 250), activityTotal))} of ${count(activityTotal)} saved email records.</p><table><thead><tr><th>Customer</th><th>Message</th><th>Delivery</th><th>Opens</th><th>Clicks</th><th>Issues</th></tr></thead><tbody>
        ${(data.activity || []).map(item => {
          const name = [item.first_name, item.last_name].filter(Boolean).join(' ') || 'Unknown';
          const problems = [item.bounced_at && 'Bounced', item.complained_at && 'Complaint', item.provider_failed_at && 'Failed', item.suppressed_at && 'Suppressed'].filter(Boolean).join(', ');
          return `<tr><td><b>${escapeHtml(name)}</b><small>${escapeHtml(item.recipient)}</small></td><td>${escapeHtml(item.automation_name || item.subject || 'Email')}<small>${escapeHtml(item.channel)}</small></td><td>${item.delivered_at ? `Delivered ${when(item.delivered_at)}` : escapeHtml(item.provider_status || item.status || 'Pending')}<small>Sent ${when(item.sent_at)}</small></td><td>${count(item.open_count)}<small>${item.first_opened_at ? `First ${when(item.first_opened_at)} · latest ${when(item.last_opened_at)}` : 'No tracked open'}</small></td><td>${count(item.click_count)}<small>${item.first_clicked_at ? `First ${when(item.first_clicked_at)} · latest ${when(item.last_clicked_at)}` : 'No tracked click'}</small></td><td>${escapeHtml(problems || 'None')}</td></tr>`;
        }).join('') || '<tr><td colspan="6">No email activity yet</td></tr>'}
      </tbody></table></article>`;
  };

  const applyAudience = data => {
    const audiences = data.audiences || {};
    const provider = document.querySelector('#email-compose-provider');
    provider.textContent = data.configured ? '● Resend connected' : 'Setup required';
    provider.className = data.configured ? 'email-ready' : 'email-wait';
    document.querySelector('#email-audience option[value="all"]').textContent = `All eligible contacts (${count(audiences.all)})`;
    document.querySelector('#email-audience option[value="leads"]').textContent = `Eligible leads without a purchase (${count(audiences.leads)})`;
    document.querySelector('#email-audience option[value="buyers"]').textContent = `Eligible buyers (${count(audiences.buyers)})`;
  };

  const load = async () => {
    try {
      const data = await api('/api/admin/email-center');
      applyAudience(data);
      renderMetrics(data);
    } catch (error) {
      document.querySelector('#email-result').textContent = error.message;
      metricsRoot.innerHTML = `<article class="panel"><p>${escapeHtml(error.message)}</p></article>`;
    }
  };

  const audience = document.querySelector('#email-audience');
  audience.onchange = () => document.querySelector('#email-recipient-label').classList.toggle('hidden', audience.value !== 'individual');
  document.querySelector('#email-send-form').onsubmit = async event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    const label = audience.options[audience.selectedIndex].textContent;
    if (!confirm(`Queue this email for ${label}?`)) return;
    const button = event.submitter;
    button.disabled = true;
    try {
      const result = await api('/api/admin/email-send', { method: 'POST', body: JSON.stringify(data) });
      document.querySelector('#email-result').textContent = `${result.queued} email${result.queued === 1 ? '' : 's'} queued`;
      event.target.reset();
      audience.onchange();
      await load();
    } catch (error) {
      document.querySelector('#email-result').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  document.querySelector('#email-metrics-refresh').onclick = load;
  load();
});
