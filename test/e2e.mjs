// Browser end-to-end check against the mock Gemini (yarn test:e2e).
// Chrome's fake media devices feed both channels; the mock sends goAway early
// so a connection rotation happens during the run.
//
// SCREENSHOT=path saves a frame of the running app after the rotation, unstaged.
// Browser: CHROME_PATH, else the installed Google Chrome, else Playwright's own (see browser.mjs).

import assert from 'node:assert/strict';
import { launchBrowser, openApp, startServer, VIEWPORT } from './browser.mjs';
import { installMeetDevices } from './meet-devices.mjs';

const server = await startServer({ goAwayMs: 4000 });
const problems = [];
const step = (name) => console.log(`· ${name}`);
let browser;

try {
  browser = await launchBrowser();
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await installMeetDevices(page);
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));

  const requests = [];
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/copilot') requests.push(req.postDataJSON());
  });
  await openApp(page);
  // The local UI hides Copilot. Expose its controls here to retain upstream regression coverage.
  const revealCopilot = () => page.locator('#copilot').evaluate((button) => { button.hidden = false; });
  await revealCopilot();
  const cdp = await context.newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  // Playwright contexts are incognito, which Chrome reports as its own (expected) error.
  const blocking = installabilityErrors.filter((e) => e.errorId !== 'in-incognito');
  assert.deepEqual(blocking, [], 'installable as an app');
  assert.equal((await cdp.send('Page.getAppManifest')).errors.length, 0, 'manifest parses');
  step('installable as an app');

  await page.locator('#banner[data-tone="info"]').waitFor();
  step('demo banner shown');

  const sidebarGrip = page.getByRole('separator', { name: 'Resize sidebar' });
  const copilotGrip = page.getByRole('separator', { name: 'Resize Copilot' });
  const width = () => page.locator('#sidebar').evaluate((el) => el.offsetWidth);
  const height = (view) => view.locator('#assistant').evaluate((el) => el.offsetHeight);
  async function drag(view, grip, dx, dy) {
    const { x, y, width, height } = await grip.boundingBox();
    await view.mouse.move(x + width / 2, y + height / 2);
    await view.mouse.down();
    await view.mouse.move(x + width / 2 + dx, y + height / 2 + dy, { steps: 4 });
    await view.mouse.up();
  }
  const initialWidth = await width();
  await drag(page, sidebarGrip, 120, 0);
  assert.equal(await width(), initialWidth + 120);
  await sidebarGrip.press('ArrowLeft');
  assert.equal(await width(), initialWidth + 110);
  assert.ok(await copilotGrip.isHidden());
  await page.click('#copilot');
  const initialHeight = await height(page);
  await drag(page, copilotGrip, 0, -135);
  assert.equal(await height(page), initialHeight + 135);
  await page.reload();
  await revealCopilot();
  await page.click('#copilot');
  assert.equal(await width(), initialWidth + 110);
  assert.equal(await height(page), initialHeight + 135);
  await page.setViewportSize({ width: 850, height: 480 });
  await page.waitForFunction(() => document.querySelector('#sidebar').offsetWidth <= 430 &&
    document.querySelector('.reader').offsetHeight >= 120);
  await page.setViewportSize(VIEWPORT);
  await page.waitForFunction((w) => document.querySelector('#sidebar').offsetWidth === w, initialWidth + 110);
  assert.equal(await height(page), initialHeight + 135, 'a smaller window preserves the preferred sizes');
  await sidebarGrip.dblclick();
  await copilotGrip.press('Enter');
  assert.equal(await width(), initialWidth);
  assert.equal(await height(page), initialHeight);
  await page.click('#copilot');
  step('resizing, saving, constraining and resetting panel sizes');

  await page.click('#start');
  for (const key of ['others', 'me']) {
    await page.locator(`#card-${key} [data-role="status"][data-state="live"]`).waitFor({ timeout: 10_000 });
  }
  step('both channels live');

  for (const speaker of ['others', 'me']) {
    await page.locator(`.seg[data-speaker="${speaker}"] .seg-text:not(:empty)`).first().waitFor({ timeout: 15_000 });
  }
  const first = await page.locator('.seg[data-speaker="others"] .seg-text').first().textContent();
  assert.match(first, /^(Yes|Can|That)\b/);
  const mine = await page.locator('.seg[data-speaker="me"] .seg-text').first().textContent();
  assert.match(mine, /^(Buongiorno|Prima|Il|Dobbiamo|Qualcuno)\b/);
  step('translated segments rendered for both speakers');

  // goAway arrives after 4 s: the session must rotate without errors and keep translating.
  const before = await page.locator('.seg').count();
  await page.waitForTimeout(9_000);
  assert.equal(await page.locator('[data-role="status"][data-state="error"]').count(), 0, 'no channel in error');
  assert.ok((await page.locator('.seg').count()) > before, 'segments keep arriving after rotation');
  step('rotation after goAway is seamless');

  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT });

  // Floating captions in a small window: they overflow, follow the newest line, hold still while
  // scrolled up and return to the end with "Back to live".
  const [pipPage] = await Promise.all([context.waitForEvent('page'), page.click('#pip')]);
  await pipPage.setViewportSize({ width: 480, height: 160 });
  const pipState = () =>
    page.evaluate(() => {
      const doc = documentPictureInPicture.window.document;
      const list = doc.querySelector('.pip-feed');
      return {
        lines: list.children.length,
        segments: document.querySelectorAll('.seg').length,
        overflow: list.scrollHeight > list.clientHeight,
        top: list.scrollTop,
        atEnd: list.scrollHeight - list.scrollTop - list.clientHeight < 2,
        jump: !doc.querySelector('.jump').hidden,
      };
    });
  const nextLine = async (after) => {
    await pipPage.waitForFunction((n) => document.querySelector('.pip-feed').children.length > n, after, { timeout: 15_000 });
    return pipState();
  };
  let pipNow = await pipState();
  assert.equal(pipNow.lines, pipNow.segments, 'captions mirror the whole transcript');
  pipNow = await nextLine(pipNow.lines);
  assert.ok(pipNow.overflow && pipNow.atEnd && !pipNow.jump, `captions follow the newest line: ${JSON.stringify(pipNow)}`);
  await pipPage.locator('.pip-feed').evaluate((list) => list.scrollTo(0, 0));
  await pipPage.waitForTimeout(100);
  pipNow = await nextLine((await pipState()).lines);
  assert.ok(pipNow.top === 0 && pipNow.jump, `scrolled-up captions hold still: ${JSON.stringify(pipNow)}`);
  await pipPage.click('.jump');
  pipNow = await nextLine((await pipState()).lines);
  assert.ok(pipNow.atEnd && !pipNow.jump, `"Back to live" follows again: ${JSON.stringify(pipNow)}`);
  await Promise.all([pipPage.waitForEvent('close'), page.click('#pip')]);
  step('floating captions scroll and follow the newest line');

  // A played translation must not reach the other channel's microphone (target Italian), which would
  // translate it back in a loop; the meeting channel (target English) keeps hearing. The fake
  // microphone beeps every 500 ms, so a meter that stays at zero means a muted input.
  const peakLevels = (afterTranslatedWord) =>
    page.evaluate(async (wait) => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const lastWord = () => [...document.querySelectorAll('.seg[data-speaker="others"] .seg-text')].at(-1)?.textContent;
      const before = lastWord();
      while (wait && lastWord() === before) await sleep(10);
      await sleep(150); // the meter still shows the chunk before
      const level = (key) => parseFloat(document.querySelector(`#card-${key} [data-role="level"]`).style.transform.slice(7)) || 0;
      const peak = { others: 0, me: 0 };
      for (let t = 0; t < 500; t += 20, await sleep(20)) for (const key in peak) peak[key] = Math.max(peak[key], level(key));
      return peak;
    }, afterTranslatedWord);
  await page.check('#card-others [data-field="listen"]');
  let peak = await peakLevels(true);
  assert.ok(peak.me === 0 && peak.others > 0, `the microphone is muted while the translation plays: ${JSON.stringify(peak)}`);
  await page.uncheck('#card-others [data-field="listen"]');
  peak = await peakLevels(false);
  assert.ok(peak.me > 0, `the microphone hears again once playback stops: ${JSON.stringify(peak)}`);
  step('played translation does not loop back into the other channel');

  // With a single channel running, switching its source restarts it instead of stopping the session.
  await page.click('#card-others [data-field="enabled"]');
  await page.locator('#card-others [data-role="status"][data-state="stopped"]').waitFor();
  await page.selectOption('#card-me [data-field="source"]', { index: 0 });
  await page.locator('#card-me [data-field="source"]').dispatchEvent('change');
  await page.locator('#card-me [data-role="status"][data-state="live"]').waitFor({ timeout: 10_000 });
  assert.equal(await page.textContent('#start'), 'Stop');
  await page.click('#card-others [data-field="enabled"]');
  await page.locator('#card-others [data-role="status"][data-state="live"]').waitFor({ timeout: 10_000 });
  step('source change and channel toggles while live');

  await page.click('#copilot');
  assert.equal(requests.length, 0, 'opening Copilot never sends transcript data');
  await page.click('[data-action="summary"]');
  // Capture just the opt-in timer without changing the live audio or rotation clocks.
  await page.evaluate(() => {
    const schedule = window.setInterval;
    window.setInterval = (callback, ms, ...args) => {
      if (ms === 120000) window.refreshSummary = callback;
      return schedule(callback, ms, ...args);
    };
  });
  await page.check('.auto-summary');
  assert.equal(requests[0].language, 'en');
  assert.match(requests[0].transcript, /Meeting: /);
  assert.match(requests[0].transcript, /You: /);
  // Wait for a new utterance, not just a translation or an interim text update.
  const rowCount = await page.locator('.seg').count();
  await page.locator('.seg').nth(rowCount).locator('.seg-original:not(:empty)').waitFor({ timeout: 10000 });
  await page.evaluate(() => window.refreshSummary());
  assert.equal(requests.length, 2, 'new speech refreshes a live summary');
  step('live summary is opt-in');

  await page.click('#start');
  for (const key of ['others', 'me']) {
    await page.locator(`#card-${key} [data-role="status"][data-state="stopped"]`).waitFor();
  }
  assert.equal(await page.textContent('#start'), 'Start');
  assert.ok(!(await page.isChecked('.auto-summary')), 'refresh stops with the call');
  step('stop');

  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  assert.match(download.suggestedFilename(), /^transcript-.*\.md$/);
  step('markdown export');

  await page.reload();
  await revealCopilot();
  assert.ok((await page.locator('.seg').count()) > 0, 'transcript restored after reload');
  step('transcript persisted');

  // With the session stopped, no incoming text can mask a missed resize or font change.
  const atEnd = (list) => list.scrollHeight - list.scrollTop - list.clientHeight < 2;
  const [history] = await Promise.all([context.waitForEvent('page'), page.click('#pip')]);
  const captions = history.locator('.pip-feed');
  await history.setViewportSize({ width: 460, height: 180 });
  await history.evaluate(() => document.fonts.ready);
  await history.waitForFunction(atEnd, await captions.elementHandle());
  await history.setViewportSize({ width: 320, height: 135 });
  await history.waitForFunction(atEnd, await captions.elementHandle());
  const size = Number(await page.inputValue('#font-size'));
  await history.click('.pip-tools button:last-child');
  assert.equal(Number(await page.inputValue('#font-size')), size + 1);
  assert.ok(await captions.evaluate(atEnd));
  await captions.evaluate((list) => list.scrollTo(0, 0));
  await history.locator('.jump').waitFor();
  await history.click('.pip-tools button:first-child');
  assert.equal(await captions.evaluate((list) => list.scrollTop), 0);
  await history.click('.jump');
  assert.ok(await captions.evaluate(atEnd));
  await history.locator('.pip-copilot').evaluate((button) => { button.hidden = false; });
  await history.click('.pip-copilot');
  await history.selectOption('.pip-actions', 'reply');
  await history.locator('.copy-answer').waitFor();
  assert.equal(requests.at(-1).language, 'it', 'replies use the microphone target');
  assert.match(await history.textContent('.answer'), /giovedì/);
  await history.click('[data-action="alternative"]');
  await history.waitForFunction(() => document.querySelector('.answer').textContent.includes('pomeriggio'));
  assert.ok(requests.at(-1).detail.includes('giovedì'));
  const floatingGrip = history.getByRole('separator', { name: 'Resize Copilot' });
  await floatingGrip.press('Home');
  const small = await height(history);
  await floatingGrip.press('ArrowUp');
  assert.equal(await height(history), small + 10);
  await history.click('.assistant-close');
  assert.ok(await floatingGrip.isHidden());
  await history.click('.pip-copilot');
  assert.equal(await height(history), small + 10);
  assert.ok(await page.locator('#assistant').evaluate((el) => !el.classList.contains('is-sized')));
  await history.click('.assistant-close');
  await history.waitForFunction(atEnd, await captions.elementHandle());
  await history.close();
  await page.waitForSelector('#pip[aria-pressed="false"]');
  step('resizing and reading saved captions');

  await page.click('#panel');
  assert.ok(await page.isHidden('#sidebar'));
  await page.setViewportSize({ width: 320, height: 600 });
  await page.click('#sources');
  assert.ok(await page.isVisible('#sidebar'));
  assert.ok(await sidebarGrip.isHidden(), 'the narrow overlay has no width control');
  await page.keyboard.press('Escape');
  assert.ok(await page.isHidden('#sidebar'));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.uncheck('#show-original');
  assert.ok(await page.locator('.seg-original').first().isHidden());
  await page.check('#show-original');
  const feed = page.locator('#feed');
  assert.ok(await feed.evaluate(atEnd));
  await feed.evaluate((list) => list.scrollTo(0, 0));
  await page.click('#jump');
  assert.ok(await feed.evaluate(atEnd));
  step('narrow window, source controls and transcript navigation');

  await page.click('#copilot');
  assert.match(await page.textContent('.answer'), /pomeriggio/, 'the PiP answer is shared');
  await page.fill('.question', 'When is the demo?');
  await page.press('.question', 'Enter');
  await page.locator('.copy-answer').waitFor();
  assert.equal(requests.at(-1).detail, 'When is the demo?');
  await page.click('[data-action="notes"]');
  const [notes] = await Promise.all([page.waitForEvent('download'), page.click('.save-notes')]);
  assert.match(notes.suggestedFilename(), /^meeting-notes-.*\.md$/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.click('.assistant-close');
  const line = page.locator('.seg').first();
  await line.locator('.explain-line').evaluate((button) => { button.hidden = false; });
  await line.hover();
  const word = await line.locator('.seg-text').evaluate((el) => {
    const range = document.createRange();
    range.setStart(el.firstChild, 0);
    range.setEnd(el.firstChild, 3);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return range.toString();
  });
  await line.locator('.explain-line').click();
  await page.locator('.copy-answer').waitFor();
  assert.equal(requests.at(-1).action, 'explain');
  assert.equal(requests.at(-1).transcript, word, 'only the selection is sent for explanation');
  page.once('dialog', (dialog) => dialog.accept());
  await page.click('#clear');
  assert.ok(await page.isHidden('.assistant-result'));
  assert.equal(await page.inputValue('.question'), '');
  const count = requests.length;
  await page.click('[data-action="summary"]');
  await page.locator('.answer.failed').waitFor();
  assert.equal(requests.length, count, 'clearing prevents sending old context');
  step('Copilot questions, notes, selected text and clearing');

  assert.deepEqual(problems, [], 'no console errors');
  console.log('e2e ok');
} finally {
  await browser?.close();
  server.kill();
}
