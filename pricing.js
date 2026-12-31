/* =====================================================================
   pricing.js — price split testing for the IntelliPay Research funnel.

   Every page sets window.PRICE_CFG before loading this file. The URL
   parameter picks a variant, and this swaps four things at once so they
   can never disagree:

     1. the VTurb player (a different VSL per price)
     2. the stream preload in <head>
     3. the checkout link, with the coupon on the end as cid=
     4. every price shown on the page

   If the parameter is missing or unknown, the default variant is used,
   so a bare link always works.

   The chosen variant is remembered and carried onto the next page, so a
   visitor who came in on one test stays inside it through the funnel.
   ===================================================================== */
(function () {
  'use strict';

  var CFG = window.PRICE_CFG;
  if (!CFG || !CFG.variants) return;

  /* ---------------- pick the variant ---------------- */
  var q = new URLSearchParams(location.search);
  var want = (q.get(CFG.param) || '').replace(/[^0-9]/g, '');

  if (!want) {                                    // nothing in the URL
    /* The affiliate hop at /go/ records the chosen price before sending the
       visitor to the checkout. Read the chosen price
       back here: session first, then local, then the cookie. */
    var KEY = (CFG.store || 'ip_') + CFG.param;
    try { want = sessionStorage.getItem(KEY) || ''; } catch (e) {}
    if (!want) { try { want = localStorage.getItem(KEY) || ''; } catch (e) {} }
    if (!want) {
      try {
        var m = document.cookie.match(new RegExp('(^|; )' + KEY + '=([^;]*)'));
        if (m) want = decodeURIComponent(m[2]);
      } catch (e) {}
    }
    want = String(want).replace(/[^0-9]/g, '');
  }
  if (!CFG.variants[want]) want = CFG.def;

  var V = CFG.variants[want];
  /* a variant whose ids are still placeholders must not be handed to VTurb —
     it answers with "Video not found" in front of the visitor */
  var ready = !!V.player && V.player.indexOf('REPLACE') !== 0;
  if (!ready) {
    document.documentElement.className += ' noplayer';
  }
  try { sessionStorage.setItem((CFG.store || 'ip_') + CFG.param, want); } catch (e) {}
  window.PRICE_PICKED = want;

  /* ---------------- preloads, as early as possible ---------------- */
  function head(tag, attrs) {
    var el = document.createElement(tag);
    for (var k in attrs) el.setAttribute(k, attrs[k]);
    document.head.appendChild(el);
  }
  if (ready) {
    head('link', { rel: 'preload', as: 'script',
      href: 'https://scripts.converteai.net/' + CFG.account + '/players/' + V.player + '/v4/player.js' });
  }
  if (ready && V.stream) {
    head('link', { rel: 'preload', as: 'fetch', crossorigin: 'anonymous',
      href: 'https://cdn.converteai.net/' + CFG.account + '/' + V.stream + '/main.m3u8' });
  }

  /* ---------------- the player ---------------- */
  var playerLoaded = false;
  window.loadPricedPlayer = function () {
    wire();                       /* the element must have its id first */
    if (playerLoaded || !ready) return;
    playerLoaded = true;
    var s = document.createElement('script');
    s.src = 'https://scripts.converteai.net/' + CFG.account + '/players/' + V.player + '/v4/player.js';
    s.async = true;
    document.head.appendChild(s);
  };

  /* The page's own script can call loadPricedPlayer() before DOMContentLoaded
     fires — an inline script at the end of <body> runs first. If that happened
     the player was loaded against an element that had not been given its id
     yet, and VTurb rendered nothing until a refresh reordered things. wire()
     is now idempotent and is run before the player script is ever appended. */
  var wired = false;
  function wire() {
    if (wired) return;
    wired = true;
    /* the smart player element has no id in the markup — it gets the id of
       whichever VSL this variant uses, then the script is loaded */
    var el = document.querySelector('[data-vturb]');
    if (el && ready) {
      el.id = 'vid-' + V.player;
      if (CFG.autoload !== false) window.loadPricedPlayer();
    }

    /* every checkout link gets this variant's product and coupon */
    var links = document.querySelectorAll('[data-buy]');
    for (var i = 0; i < links.length; i++) {
      links[i].setAttribute('href', buyUrl(links[i].getAttribute('data-buy')));
    }

    /* every price on the page */
    paint('[data-price]', V.price);
    paint('[data-was]', V.was);
    paint('[data-off]', V.off);

    /* keep the test running across internal links */
    var all = document.querySelectorAll("a[href^='/'], a[href^='./'], a[href^='../']");
    for (var j = 0; j < all.length; j++) {
      try {
        var u = new URL(all[j].href);
        q.forEach(function (val, k) { if (!u.searchParams.has(k)) u.searchParams.set(k, val); });
        u.searchParams.set(CFG.param, want);
        if (CFG.carry) {
          CFG.carry.forEach(function (p) {
            var v = q.get(p);
            if (v && !u.searchParams.has(p)) u.searchParams.set(p, v);
          });
        }
        all[j].href = u.toString();
      } catch (e) {}
    }
  }

  function buyUrl(mode) {
    var base = V.link || '';
    if (!base) return '#';
    var u;
    try { u = new URL(base); } catch (e) { return base; }
    if (mode === 'ocu') u.searchParams.set('ocu', 'yes');
    if (V.cid) u.searchParams.set('cid', V.cid);
    return u.toString();
  }

  function paint(sel, value) {
    if (value == null) return;
    var n = document.querySelectorAll(sel);
    for (var i = 0; i < n.length; i++) n[i].textContent = value;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wire);
  } else {
    wire();
  }
})();
