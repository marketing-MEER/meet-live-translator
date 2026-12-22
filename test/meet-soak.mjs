import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { BASE, startServer, VIEWPORT } from './browser.mjs';
import { installMeetDevices } from './meet-devices.mjs';

const server = await startServer({ goAwayMs: 240_000 });
let browser;
try {
  browser = await chromium.launch({
    channel: 'chrome',
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  console.log(`Chrome ${browser.version()}, demo mode, native capture and worklets, simulated output devices`);
  const page = await browser.newPage({ viewport: VIEWPORT });
  const problems = [];
  let rotations = 0;
  page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
    if (JSON.parse(payload.toString()).goAway) rotations++;
  }));
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  await installMeetDevices(page);
  await page.goto(BASE);
  await page.locator('#banner[data-tone="info"]').waitFor();
  await page.click('#show-devices');
  await page.waitForFunction(() => document.querySelector('#card-others [data-field="source"]').options.length > 1);
  await page.selectOption('#card-others [data-field="source"]', 'default');
  await page.selectOption('#card-others [data-field="output"]', 'headphones');
  await page.click('#start');
  await page.waitForFunction(() => window.meetAudio['virtual-cable']?.chunks > 3 && window.meetAudio.headphones?.chunks > 3);
  const start = Date.now();
  let dropped = 0;
  const previous = { 'virtual-cable': 0, headphones: 0 };
  for (let minute = 1; minute <= 15; minute++) {
    await page.waitForTimeout(Math.max(0, start + minute * 60_000 - Date.now() - 3_000));
    if ([1, 6, 11, 14].includes(minute)) {
      const count = await page.evaluate(() => window.dropMeetSockets());
      assert.ok(count >= 2, 'both streams were connected before forced disconnect');
      dropped += count;
      console.log(`Forced disconnect of ${count} WebSockets near minute ${minute}`);
    }
    await page.waitForTimeout(Math.max(0, start + minute * 60_000 - Date.now()));
    await page.waitForFunction(() => document.querySelectorAll('[data-role="status"][data-state="live"]').length === 2);
    const stats = await page.evaluate(() => {
      const result = {};
      for (const [sink, info] of Object.entries(window.meetAudio)) {
        result[sink] = { ...info, ageMs: performance.now() - info.lastAt };
        info.maxLagMs = info.maxGapMs = 0;
      }
      return result;
    });
    console.log(`After ${((Date.now() - start) / 1000).toFixed(1)} s, goAway frames: ${rotations}, outputs: ${JSON.stringify(stats)}`);
    for (const sink of ['virtual-cable', 'headphones']) {
      assert.ok(stats[sink].chunks - previous[sink] >= 70, 'audio keeps flowing each minute');
      previous[sink] = stats[sink].chunks;
      assert.ok(stats[sink].maxLagMs < 350, 'scheduled playout delay stays bounded');
      assert.ok(stats[sink].maxGapMs < 8000, 'playout promptly recovers');
      assert.ok(stats[sink].ageMs < 5000, 'audio was recently rendered');
    }
    assert.deepEqual(problems, []);
  }
  assert.ok(Date.now() - start >= 900_000);
  assert.ok(rotations >= 2, 'the mock forced at least one rotation per channel');
  console.log(`PASS: both channels remained usable for 15 minutes after ${dropped} forced WebSocket disconnects`);
} finally {
  await browser?.close();
  server.kill();
}
