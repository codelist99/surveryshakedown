import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('clone retains the complete review-to-claim experience', async () => {
  const html = await readFile(resolve(root, 'index.html'), 'utf8');
  for (const marker of [
    'Get paid to watch videos.',
    'Start earning money',
    'id="stage"',
    'id="rate"',
    'id="bonus"',
    'id="claim"',
    'class="buy-sec"',
    'id="tm"'
  ]) assert.match(html, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('payment configuration and affiliate forwarding remain intact', async () => {
  const [html, pricing] = await Promise.all([
    readFile(resolve(root, 'index.html'), 'utf8'),
    readFile(resolve(root, 'pricing.js'), 'utf8')
  ]);
  assert.match(html, /https:\/\/www\.jvzoo\.com\/b\/119215\/461127\/99/);
  assert.match(html, /6ad00f179b7becf84d5c1b25/);
  assert.match(html, /new URLSearchParams\(location\.search\)/);
  assert.match(pricing, /PRICE_CFG/);
});

test('all local scripts and policy pages resolve', async () => {
  const files = [
    'pricing.js', 'ads.js', 'compliance.html', 'privacy.html', 'terms.html',
    'ftc-disclaimer.html', 'refund.html', 'support.html'
  ];
  await Promise.all(files.map(file => access(resolve(root, file))));
  const html = await readFile(resolve(root, 'index.html'), 'utf8');
  for (const file of files) {
    if (file.endsWith('.html')) assert.match(html, new RegExp(`href="${file.replace('.', '\\.')}"`));
  }
  assert.match(html, /<script src="pricing\.js"><\/script>/);
  assert.match(html, /s\.src = 'ads\.js'/);
});

test('every local page link resolves without source-domain path dependencies', async () => {
  const pages = [
    'index.html', 'compliance.html', 'privacy.html', 'terms.html',
    'ftc-disclaimer.html', 'refund.html', 'support.html'
  ];
  for (const page of pages) {
    const html = await readFile(resolve(root, page), 'utf8');
    assert.doesNotMatch(html, /(?:href|src)="\/(?:jvz|panel)\//);
    const localLinks = [...html.matchAll(/href="([^"#]+)(?:#[^"]*)?"/g)]
      .map(match => match[1])
      .filter(link => !/^(?:https?:|mailto:|tel:)/.test(link));
    await Promise.all(localLinks.map(link => access(resolve(root, link))));
  }
});

test('persistent progress and controlled reset hooks are preserved', async () => {
  const html = await readFile(resolve(root, 'index.html'), 'utf8');
  for (const key of ['ip_step', 'ip_bal', 'ip_done', 'ip_go', 'ip_geo', 'ip_ref']) {
    assert.match(html, new RegExp(key));
  }
  assert.match(html, /URLSearchParams\(location\.search\)\.has\('reset'\)/);
  assert.match(html, /URLSearchParams\(location\.search\)\.get\('reveal'\)/);
});
