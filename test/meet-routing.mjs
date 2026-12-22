import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { BASE, startServer } from './browser.mjs';
import { installMeetDevices } from './meet-devices.mjs';

const server = await startServer();
const checks = [];
let browser;
try {
  browser = await chromium.launch({
    channel: 'chrome',
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  console.log(`Chrome ${browser.version()}, demo mode with fake media devices`);
  const page = await browser.newPage({ viewport: { width: 1280, height: 1090 } });
  page.on('pageerror', (error) => checks.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') checks.push(message.text());
  });
  await installMeetDevices(page);
  const field = (channel, name) => page.locator(`#card-${channel} [data-field="${name}"]`);
  const stats = (id) => page.evaluate((id) => window.meetAudio[id], id);
  const translatedAfter = (id, count) => page.waitForFunction(([id, count]) => window.meetAudio[id]?.translated > count, [id, count]);
  const begin = async () => {
    await page.click('#start');
    await page.waitForFunction(() => document.querySelectorAll('[data-role="status"][data-state="live"]').length === 2);
  };
  await page.goto(BASE);
  await page.locator('#banner[data-tone="info"]').waitFor();
  assert.equal(await field('others', 'target').inputValue(), 'en');
  assert.equal(await field('me', 'target').inputValue(), 'de');
  assert.ok(await field('me', 'listen').isChecked() && await field('others', 'listen').isChecked());
  assert.ok(await page.isChecked('#headphones'));
  assert.ok(!(await page.isChecked('#mute-original')));
  assert.ok(await page.isHidden('#copilot'));
  assert.match(await page.textContent('#cost'), /Only for paid accounts/);
  console.log('PASS: new settings defaults, hidden Copilot and cost label');

  await page.click('#show-devices');
  await page.waitForFunction(() => document.querySelector('#card-others [data-field="source"]').options.length > 1);
  await page.selectOption('#card-others [data-field="source"]', 'default');
  await field('others', 'output').selectOption('headphones');
  await field('me', 'output').selectOption('virtual-cable');
  assert.equal(await field('me', 'source').locator('option[value="cable-loopback"]').count(), 0);
  assert.equal(await field('others', 'output').locator('option[value="virtual-cable"]').count(), 0);
  assert.equal(await field('me', 'output').locator('option[value="headphones"]').count(), 0);
  await page.reload();
  await page.locator('#banner[data-tone="info"]').waitFor();
  assert.equal(await field('others', 'output').inputValue(), 'headphones');
  assert.equal(await field('me', 'output').inputValue(), 'virtual-cable');
  console.log('PASS: remembered exact outputs and exclusion of cable loopback and wrong outputs');

  await page.evaluate(() => window.removeMeetDevice('virtual-cable'));
  await field('me', 'output-warning').waitFor();
  await begin();
  await translatedAfter('headphones', 2);
  assert.equal(await stats('virtual-cable'), undefined);
  assert.ok(await page.isDisabled('#real-voice'));
  assert.match(await field('me', 'output-warning').textContent(), /Install or reconnect VB-CABLE/);
  await page.evaluate(() => window.restoreMeetDevice('virtual-cable'));
  await translatedAfter('virtual-cable', 2);
  await field('me', 'output').selectOption('auto');
  await translatedAfter('virtual-cable', (await stats('virtual-cable')).translated);
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT });
  console.log('PASS: German stays silent with no cable, then resumes on the cable');

  await field('me', 'listen').uncheck();
  const peakDuringEnglish = () => page.evaluate(async () => {
    const chunks = () => window.meetAudio.headphones.translated;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const start = chunks();
    while (chunks() === start) await wait(10);
    await wait(150);
    let peak = 0;
    for (let t = 0; t < 500; t += 20) {
      peak = Math.max(peak, Number(document.querySelector('#card-me [data-role="level"]').style.transform.slice(7, -1)));
      await wait(20);
    }
    return peak;
  });
  assert.ok(await peakDuringEnglish() > 0, 'headphones setting keeps the mic open');
  await page.uncheck('#headphones');
  assert.equal(await peakDuringEnglish(), 0, 'echo protection still silences the You microphone with headphones off');
  await page.check('#headphones');
  await field('me', 'listen').check();
  console.log('PASS: headphones keep the microphone open and switching them off restores echo protection');

  await page.click('#real-voice');
  await page.waitForFunction(() => window.meetAudio['virtual-cable'].raw > 5);
  const duringRaw = await stats('virtual-cable');
  await page.waitForTimeout(1000);
  assert.equal((await stats('virtual-cable')).translated, duringRaw.translated);
  assert.ok((await stats('virtual-cable')).raw > duringRaw.raw);
  await page.click('#real-voice');
  const afterRaw = await stats('virtual-cable');
  await translatedAfter('virtual-cable', afterRaw.translated);
  assert.equal((await stats('virtual-cable')).raw, afterRaw.raw);
  assert.equal((await stats('virtual-cable')).overlaps, 0);
  console.log('PASS: My real voice sends only raw mic PCM, then returns to translation without overlap');

  await page.evaluate(() => window.failMeetDevice('virtual-cable'));
  await field('me', 'output-warning').waitFor();
  assert.match(await field('me', 'output-warning').textContent(), /Chrome could not open/);
  await page.evaluate(() => window.removeMeetDevice('virtual-cable'));
  const lostCable = await stats('virtual-cable');
  await translatedAfter('headphones', (await stats('headphones')).translated + 2);
  assert.equal((await stats('virtual-cable')).chunks, lostCable.chunks);
  assert.ok(await page.isDisabled('#real-voice'));
  await page.evaluate(() => window.removeMeetDevice('headphones'));
  await field('others', 'output-warning').waitFor();
  const lostHeadphones = await stats('headphones');
  await page.waitForTimeout(500);
  assert.equal((await stats('headphones')).chunks, lostHeadphones.chunks);
  assert.equal(await field('others', 'output').inputValue(), 'headphones');
  await page.evaluate(() => window.restoreMeetDevice('headphones'));
  await translatedAfter('headphones', lostHeadphones.translated);
  await page.click('#start');
  for (const width of [360, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 760 });
    const sidebar = page.locator('#sidebar');
    if (await sidebar.isHidden()) await page.click('#sources');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await page.isVisible('#show-devices'));
  }
  assert.deepEqual(checks, []);
  console.log('PASS: cable error and removal fail closed, Bluetooth removal preserves choice and recovers');
} finally {
  await browser?.close();
  server.kill();
}
