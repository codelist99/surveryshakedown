(() => {
  'use strict';

  const query = new URLSearchParams(location.search);
  const paymentId = query.get('payment_id') || query.get('transaction_id') || query.get('txn');
  const allowedTracking = new Set(['aid', 'tid', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']);
  const tracking = new URLSearchParams();
  query.forEach((value, key) => {
    if (allowedTracking.has(key.toLowerCase()) && value.trim()) tracking.set(key, value);
  });

  const withTracking = path => tracking.toString() ? `${path}?${tracking}` : path;
  let checkoutReady;

  function showMessage(link, message) {
    let box = link.parentElement?.querySelector(':scope > .commas-message');
    if (!box) {
      box = document.createElement('p');
      box.className = 'commas-message';
      box.setAttribute('role', 'alert');
      box.style.cssText = 'margin:12px auto 0;max-width:620px;padding:10px 12px;border:1px solid #efb5b5;border-radius:8px;background:#fff1f1;color:#a20d0d;font:600 14px/1.4 Arial,sans-serif;text-align:center';
      link.insertAdjacentElement('afterend', box);
    }
    box.textContent = message;
  }

  async function completeFrontCheckout() {
    if (!paymentId || !location.pathname.match(/^\/upsell1\/?$/)) return true;
    const response = await fetch('/api/checkout/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paymentId, tracking: Object.fromEntries(tracking) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Payment confirmation is still processing.');
    return true;
  }

  function ensureCheckoutReady() {
    if (!checkoutReady) {
      checkoutReady = completeFrontCheckout().catch(error => {
        checkoutReady = null;
        throw error;
      });
    }
    return checkoutReady;
  }

  if (paymentId && location.pathname.match(/^\/upsell1\/?$/)) {
    ensureCheckoutReady().catch(() => {});
  }

  document.addEventListener('click', async event => {
    const link = event.target.closest?.('a[data-commas-product]');
    if (!link) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (link.dataset.processing === 'true') return;

    const original = link.innerHTML;
    link.dataset.processing = 'true';
    link.setAttribute('aria-busy', 'true');
    link.style.pointerEvents = 'none';
    link.style.opacity = '.72';
    link.innerHTML = '<span style="display:block;text-align:center">Processing&hellip;</span>';

    try {
      await ensureCheckoutReady();
      const response = await fetch('/api/purchase', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ product: link.dataset.commasProduct })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'The upgrade could not be completed.');
      location.assign(withTracking(data.next || link.dataset.next));
    } catch (error) {
      link.innerHTML = original;
      link.style.pointerEvents = '';
      link.style.opacity = '';
      link.removeAttribute('aria-busy');
      delete link.dataset.processing;
      showMessage(link, error.message || 'The upgrade could not be completed.');
    }
  }, true);

  document.addEventListener('click', async event => {
    const link = event.target.closest?.('a[data-next-offer]');
    if (!link || !paymentId || !location.pathname.match(/^\/upsell1\/?$/)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (link.dataset.processing === 'true') return;

    const original = link.innerHTML;
    link.dataset.processing = 'true';
    link.setAttribute('aria-busy', 'true');
    link.style.pointerEvents = 'none';
    link.style.opacity = '.72';
    link.textContent = 'Continuing\u2026';

    try {
      await ensureCheckoutReady();
      location.assign(withTracking(link.dataset.nextOffer));
    } catch (error) {
      link.innerHTML = original;
      link.style.pointerEvents = '';
      link.style.opacity = '';
      link.removeAttribute('aria-busy');
      delete link.dataset.processing;
      showMessage(link, error.message || 'Payment confirmation is still processing.');
    }
  }, true);

  document.querySelectorAll('a[data-next-offer]').forEach(link => {
    link.href = withTracking(link.dataset.nextOffer);
  });
})();

