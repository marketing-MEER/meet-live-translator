import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { confirmedKey } from '../launcher.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const runs = join(root, 'runs');
await mkdir(runs, { recursive: true });

test('launcher requires Free-plan confirmation and remembers only a salted fingerprint', async () => {
  const fixture = await mkdtemp(join(runs, 'launcher-test-'));
  const profile = join(fixture, 'profile');
  const stateDir = join(fixture, 'state');
  const secrets = join(profile, '.claude', 'secrets');
  const keyFile = join(secrets, 'gemini-api-key.txt');
  const recordFile = join(stateDir, 'billing-confirmation.json');
  const key = 'invented-for-launcher-tests';
  const questions = [];
  const messages = [];
  let answer = 'no';
  const options = {
    profile, stateDir,
    ask: async (question) => { questions.push(question); return answer; },
    print: (message) => messages.push(message),
  };
  await assert.rejects(confirmedKey(options), /Gemini key file is missing/);
  await mkdir(secrets, { recursive: true });
  await writeFile(keyFile, `\uFEFF  ${key} \r\n`);
  assert.equal(await confirmedKey(options), null);
  await assert.rejects(readFile(recordFile), { code: 'ENOENT' });
  assert.match(messages[0], /AI Studio.*API keys.*Plan.*Free/);
  assert.equal(questions[0].trim(), 'Is billing switched off for this key in Google AI Studio? Type yes to continue');

  answer = 'yes';
  assert.equal(await confirmedKey(options), key);
  const saved = await readFile(recordFile, 'utf8');
  assert.doesNotMatch(saved, new RegExp(key));
  const confirmation = JSON.parse(saved);
  assert.match(confirmation.salt, /^[a-f0-9]{64}$/);
  assert.match(confirmation.fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(await confirmedKey(options), key);
  assert.equal(questions.length, 2, 'the same normalized key skips the prompt');

  const replacement = 'another-invented-key';
  await writeFile(keyFile, replacement);
  answer = 'maybe';
  assert.equal(await confirmedKey(options), null);
  assert.equal(await readFile(recordFile, 'utf8'), saved);
  answer = 'yes';
  assert.equal(await confirmedKey(options), replacement);
  const updated = JSON.parse(await readFile(recordFile, 'utf8'));
  assert.notEqual(updated.salt, confirmation.salt);
  assert.notEqual(updated.fingerprint, confirmation.fingerprint);
  assert.equal(questions.length, 4, 'a changed key always requires a fresh answer');

  await writeFile(keyFile, 'invented\nsecond-invented-line');
  await assert.rejects(confirmedKey(options), /one non-empty line/);
  assert.ok(messages.every((message) => !message.includes(key) && !message.includes(replacement)));
});

test('start.cmd handles a missing key and exits on a declined confirmation', { skip: process.platform !== 'win32' }, async () => {
  const profile = await mkdtemp(join(runs, 'launcher-profile-'));
  const launch = (input) => spawnSync('cmd.exe', ['/d', '/c', '.\\start.cmd'], {
    cwd: root,
    env: { ...process.env, USERPROFILE: profile },
    input,
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
  });
  const missing = launch('');
  assert.equal(missing.status, 1, missing.error?.message);
  assert.match(missing.stderr, /Gemini key file is missing/);
  const secrets = join(profile, '.claude', 'secrets');
  await mkdir(secrets, { recursive: true });
  await writeFile(join(secrets, 'gemini-api-key.txt'), 'invented-declined-key');
  const declined = launch('no\r\n');
  assert.equal(declined.status, 0, declined.error?.message);
  assert.match(declined.stdout, /Is billing switched off/);
  assert.doesNotMatch(declined.stdout + declined.stderr, /invented-declined-key|is running at/);
});
