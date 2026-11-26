import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';

// Mobile budget for the fixture lesson (issue #61). Values and how to update
// them: docs/DEVELOPMENT.md#mobile-performance-budget.
const budget = JSON.parse(readFileSync('tests/browser/performance-budget.json', 'utf8'));

function kind(path) {
  if (path.endsWith('.css')) return 'css';
  if (path.endsWith('.js')) return 'js';
  if (/\.(woff2?|ttf)$/.test(path)) return 'font';
  return 'other';
}

test('fixture lesson stays within the mobile budget', async ({ page, baseURL }) => {
  const { network, viewport } = budget.profile;
  await page.setViewportSize(viewport);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: network.latencyMs,
    downloadThroughput: network.downloadBytesPerSecond,
    uploadThroughput: network.uploadBytesPerSecond,
  });
  await page.addInitScript(() => {
    window.learnooShift = 0;
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) window.learnooShift += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });

  await page.goto('/lesson');
  await page.waitForFunction(() => window.learnooMetrics, null, { polling: 'raf' });
  const displayMs = await page.evaluate(() => performance.now());
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');

  const measured = await page.evaluate(() => ({
    html: performance.getEntriesByType('navigation')[0].transferSize,
    resources: performance.getEntriesByType('resource')
      .filter(r => new URL(r.name).origin === location.origin)
      .map(r => ({ path: new URL(r.name).pathname, bytes: r.transferSize })),
    errors: window.learnooMetrics.errors,
    shift: window.learnooShift,
  }));
  const bytes = { html: measured.html, css: 0, js: 0, font: 0, other: 0 };
  for (const r of measured.resources) bytes[kind(r.path)] += r.bytes;
  bytes.total = Object.values(bytes).reduce((a, b) => a + b, 0);
  const result = { bytes, displayMs: Math.round(displayMs), cls: measured.shift };
  writeFileSync('test-results/performance-budget.json', JSON.stringify({ ...result, resources: measured.resources }, null, 2));
  await test.info().attach('performance-budget', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });

  expect(measured.errors, 'formula rendering errors').toBe(0);
  for (const [type, max] of Object.entries(budget.maxBytes)) {
    expect(bytes[type], `${type} bytes ${bytes[type]} over budget ${max}`).toBeLessThanOrEqual(max);
  }
  expect(result.displayMs, `text and formulas displayed after ${result.displayMs} ms, budget ${budget.maxDisplayMs} ms`).toBeLessThanOrEqual(budget.maxDisplayMs);
  expect(result.cls, `cumulative layout shift ${result.cls}, budget ${budget.maxLayoutShift}`).toBeLessThanOrEqual(budget.maxLayoutShift);
});
