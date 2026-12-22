import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const HOST = '127.0.0.1';
const PORT = 5173;
const URL_LOCAL = `http://${HOST}:${PORT}`;
const CONFIRMATION = 'billing-confirmation.json';

function fingerprint(key, salt) {
  return createHash('sha256').update(Buffer.from(salt, 'hex')).update(key, 'utf8').digest('hex');
}

export async function confirmedKey({ profile, stateDir, ask, print }) {
  const keyFile = process.env.GEMINI_KEY_FILE || join(profile, '.claude', 'secrets', 'gemini-api-key.txt');
  let key;
  try {
    key = (await readFile(keyFile, 'utf8')).trim();
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Gemini key file is missing. Create it, then open start.cmd again.');
    throw new Error('Could not read the Gemini key file.');
  }
  if (!key || /\r|\n/.test(key)) throw new Error('The Gemini key file must contain one non-empty line.');

  const file = join(stateDir, CONFIRMATION);
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (/^[a-f0-9]{64}$/.test(saved?.salt) && saved.fingerprint === fingerprint(key, saved.salt)) return key;
  } catch {
    // A missing or unreadable confirmation requires a fresh answer.
  }

  print('In Google AI Studio, open API keys. The Plan column for this key must say Free.');
  const answer = await ask('Is billing switched off for this key in Google AI Studio? Type yes to continue ');
  if (answer.trim().toLowerCase() !== 'yes') return null;

  const salt = randomBytes(32).toString('hex');
  await mkdir(stateDir, { recursive: true });
  const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  await writeFile(temporary, JSON.stringify({ salt, fingerprint: fingerprint(key, salt) }) + '\n', { flag: 'wx' });
  await rename(temporary, file);
  return key;
}

async function ask(question) {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await readline.question(question);
  } catch {
    return '';
  } finally {
    readline.close();
  }
}

function chromePath() {
  return [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    .filter(Boolean)
    .map((dir) => join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    .find((file) => existsSync(file));
}

async function main(args) {
  if (args.length && (args.length !== 1 || args[0] !== '--demo')) {
    throw new Error('Use start.cmd for live translation or start.cmd --demo for a local test.');
  }
  const demo = args[0] === '--demo';
  const stateDir = join(ROOT, 'runs');
  const key = demo ? '' : await confirmedKey({ profile: process.env.USERPROFILE, stateDir, ask, print: console.log });
  if (key === null) return;
  const chrome = chromePath();
  if (!chrome) throw new Error('Google Chrome was not found. Open start.cmd again after Chrome is installed.');

  Object.assign(process.env, {
    MEET_TRANSLATOR_LOCAL: '1',
    HOST,
    PORT: String(PORT),
    GEMINI_MODEL: 'gemini-4-live-translate',
    GEMINI_API_KEY: key,
    APP_PASSWORD: '',
    EDGE_SECRET: '',
    MOCK_GEMINI: demo ? '1' : '0',
  });
  let createServer;
  try {
    ({ createServer } = await import('./server.js'));
  } finally {
    delete process.env.GEMINI_API_KEY;
  }

  const server = createServer();
  if (demo) {
    try {
      const { attachMockGemini } = await import('./mock/gemini-mock.js');
      attachMockGemini(server);
    } catch {
      throw new Error('Demo needs the development packages. In this folder, run npm.cmd install --ignore-scripts --no-package-lock.');
    }
  }
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, HOST, resolve);
  });
  console.log(`Meet Translator is running at ${URL_LOCAL}${demo ? ' (demo mode)' : ''}. Leave this window open during the call.`);
  const chromeArgs = demo
    ? ['--no-first-run', '--no-default-browser-check', `--user-data-dir=${join(stateDir, 'demo-chrome')}`, URL_LOCAL]
    : [URL_LOCAL];
  const client = spawn(chrome, chromeArgs, { detached: true, stdio: 'ignore' });
  client.once('error', () => console.log(`Could not open Chrome. Open ${URL_LOCAL} in Chrome.`));
  client.unref();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? 'Meet Translator is already running on port 5173. Close its other window first.' : error.message);
    if (process.stdin.isTTY) await ask('Press Enter to close. ');
    process.exitCode = 1;
  }
}
