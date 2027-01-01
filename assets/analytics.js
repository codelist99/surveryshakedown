(() => {
  'use strict';
  let sessionId = '';
  try {
    sessionId = sessionStorage.getItem('ipr_analytics_session') || crypto.randomUUID();
    sessionStorage.setItem('ipr_analytics_session', sessionId);
  } catch {
    sessionId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
  const query = new URLSearchParams(location.search);
  const device = matchMedia('(max-width: 767px)').matches ? 'Mobile' : matchMedia('(max-width: 1100px)').matches ? 'Tablet' : 'Desktop';
  const send = type => {
    const payload = JSON.stringify({
      type,
      sessionId,
      page: location.pathname,
      device,
      aid: query.get('aid') || '',
      tid: query.get('tid') || '',
      utm_source: query.get('utm_source') || '',
      utm_campaign: query.get('utm_campaign') || ''
    });
    if (navigator.sendBeacon) {
      navigator.sendBeacon('/api/events', new Blob([payload], { type: 'application/json' }));
    } else {
      fetch('/api/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload, keepalive: true }).catch(() => {});
    }
  };
  send('page_view');
  document.addEventListener('click', event => {
    if (event.target.closest?.('[data-buy]')) send('checkout_start');
  }, true);
})();
