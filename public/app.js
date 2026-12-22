import { AudioSource, PcmPlayer, isCableMic, isCableSpeaker, isPhysicalId } from './audio.js';
import { createCopilot } from './copilot.js?v=2';
import { FREQUENT, LANGUAGES, languageName } from './languages.js';
import { LiveSession } from './live-session.js';
import { attachSplitter } from './resize.js';
import { Transcript } from './transcript.js';

// Paid tier, 25 audio tokens per second: $3.50 / 1M input, $21 / 1M output.
const PRICE_PER_MIN = { input: 0.00525, output: 0.0315 };
const OUTPUT_BYTES_PER_MIN = 24000 * 2 * 60;
const SETTINGS_KEY = 'live-translate:settings';
const TRANSCRIPT_KEY = 'live-translate:transcript';
const LABELS = { others: 'Meeting', me: 'You' };
const PLAYBACK_TAIL_S = 0.5; // room echo and capture latency outlast the played speech

const DEFAULTS = {
  others: { enabled: true, source: 'display', target: 'en', listen: true, output: '' },
  me: { enabled: true, source: 'default', target: 'de', listen: true, output: 'auto' },
  headphones: true,
  muteOriginal: false,
  voice: 'Kore',
  echo: false,
  context: '',
  showOriginal: true,
  fontSize: 19,
};

const $ = (selector, root = document) => root.querySelector(selector);
const settings = loadSettings();
let server = { model: 'gemini-4-live-translate', hasKey: true, mock: false };
let live = false;
let launching = false;
let startedAt = 0;
let stoppedAt = 0;
let pip = null;
const pipLines = new Map();
let pipScroll;

const channels = Object.fromEntries(
  ['others', 'me'].map((key) => [
    key,
    {
      key,
      card: $(`#card-${key}`),
      source: null,
      session: null,
      player: new PcmPlayer({ onError: () => blockOutput(key, true) }),
      sink: '',
      realVoice: false,
      starting: false,
      epoch: 0, // bumped by stopChannel to cancel a start in progress
      status: { state: 'stopped', message: '' },
      sentMs: 0,
      outBytes: 0,
    },
  ]),
);
const field = (key, name) => channels[key].card.querySelector(`[data-field="${name}"]`);
const isRunning = (ch) => Boolean(ch.session);
let deviceRefresh = 0;
let outputs = [];

// ── Transcript ─────────────────────────────────────────────────────────────

const feed = $('#feed');
const feedScroll = followLatest(feed, $('#jump'));
const segmentElements = new Map();
const transcript = new Transcript({ onChange: renderSegment });
const copilot = createCopilot({ transcript, settings, isLive: () => live, isDemo: () => server.mock, download: downloadMarkdown });
let persistTimer = 0;

function appendSegment(seg) {
  const el = $('#tpl-segment').content.firstElementChild.cloneNode(true);
  el.dataset.speaker = seg.speaker;
  const explain = $('.explain-line', el);
  explain.hidden = true;
  // Keep the text selection when the user clicks the line action.
  explain.addEventListener('mousedown', (event) => event.preventDefault());
  explain.addEventListener('click', () => {
    const selection = getSelection();
    const selected = el.contains(selection.anchorNode) && el.contains(selection.focusNode) && selection.toString().trim();
    copilot.explain(selected || seg.original.trim() || seg.translation.trim());
  });
  $('.channel-icon use', el).setAttribute('href', seg.speaker === 'me' ? '#i-me' : '#i-others');
  $('.seg-who', el).textContent = LABELS[seg.speaker] ?? seg.speaker;
  const time = $('.seg-time', el);
  const started = new Date(seg.startedAt);
  time.textContent = started.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  time.dateTime = started.toISOString();
  feed.append(el);
  segmentElements.set(seg.id, el);
  return el;
}

function renderSegment(seg, removed = false) {
  const follow = feedScroll.following();
  const el = segmentElements.get(seg.id);
  if (removed) {
    el?.remove();
    segmentElements.delete(seg.id);
  } else {
    paintSegment(el ?? appendSegment(seg), seg);
  }
  $('#empty').hidden = segmentElements.size > 0;
  if (follow) feedScroll.end();
  renderPip(seg, removed);
  // Throttled, not debounced: during a meeting the transcript changes continuously.
  persistTimer ||= setTimeout(persistTranscript, 1000);
}

function persistTranscript() {
  clearTimeout(persistTimer);
  persistTimer = 0;
  localStorage.setItem(TRANSCRIPT_KEY, JSON.stringify(transcript));
}

function paintSegment(el, seg) {
  const translation = seg.translation.trim();
  const original = seg.original.trim();
  el.classList.toggle('is-live', !seg.final);
  $('.explain-line', el).disabled = !translation && !original;
  $('.copy-line', el).disabled = !translation && !seg.final;
  $('.seg-langs', el).textContent = [seg.srcLang, seg.dstLang].filter(Boolean).join(' → ');

  // Until the translation arrives the original is shown below a typing hint;
  // a closed segment without translation (same language) shows the original as its text.
  const main = $('.seg-text', el);
  const below = $('.seg-original', el);
  main.classList.toggle('is-untranslated', !translation && seg.final);
  if (translation) {
    main.textContent = translation;
    setText(below, original, seg.interim);
  } else if (seg.final) {
    main.textContent = original;
    below.textContent = '';
  } else {
    main.textContent = '';
    setText(below, original, seg.interim);
  }
}

function setText(el, text, interim) {
  el.textContent = text;
  if (!interim) return;
  const span = document.createElement('span');
  span.className = 'seg-interim';
  span.textContent = `${text ? ' ' : ''}${interim}`;
  el.append(span);
}

// Read scrollTop before painting each chunk. A scroll event can arrive a frame late.
// Keep following across a resize unless the reader has moved up from our last position.
function followLatest(list, jump) {
  let lastTop = 0;
  function following() {
    if (list.scrollHeight - list.scrollTop - list.clientHeight < 16) return true;
    if (list.scrollTop < lastTop) lastTop = Infinity;
    return lastTop !== Infinity;
  }
  function end() {
    list.scrollTop = list.scrollHeight;
    lastTop = list.scrollTop;
    jump.hidden = true;
  }
  function reflow() {
    if (following()) end();
  }
  list.addEventListener('scroll', () => {
    jump.hidden = following();
    if (jump.hidden) lastTop = list.scrollTop;
  });
  jump.addEventListener('click', end);
  // PiP continues to resize even when Chrome throttles the main tab.
  const view = list.ownerDocument.defaultView;
  const observer = new view.ResizeObserver(reflow);
  observer.observe(list);
  return { following, end, reflow, disconnect: () => observer.disconnect() };
}

/** Applies one segment change; without a segment it rebuilds the captions from the transcript. */
function renderPip(seg, removed = false) {
  if (!pip) return;
  const doc = pip.document;
  const list = $('.pip-feed', doc);
  const follow = !seg || pipScroll.following();
  if (!seg) {
    pipLines.clear();
    list.replaceChildren(...transcript.segments.map((s) => paintPipLine(doc, s)));
  } else if (removed) {
    pipLines.get(seg.id)?.remove();
    pipLines.delete(seg.id);
  } else if (pipLines.has(seg.id)) {
    paintPipLine(doc, seg);
  } else {
    list.append(paintPipLine(doc, seg));
  }
  if (follow) pipScroll.end();
}

function paintPipLine(doc, seg) {
  let line = pipLines.get(seg.id);
  if (!line) {
    line = doc.createElement('p');
    line.dataset.speaker = seg.speaker;
    line.dir = 'auto';
    pipLines.set(seg.id, line);
  }
  line.className = `pip-line${seg.final ? '' : ' is-live'}`;
  line.textContent = seg.translation.trim() || seg.original.trim() || '…';
  return line;
}

function captionPlaceholder() {
  return live ? 'Waiting for speech…' : 'Press Start in Live Translate to begin.';
}

async function togglePip() {
  if (pip) return pip.close();
  if (!('documentPictureInPicture' in window)) {
    return toast('Floating captions require desktop Chrome.');
  }
  try {
    pip = await documentPictureInPicture.requestWindow({ width: 640, height: 200 });
  } catch {
    return toast('Could not open captions. Try again from the main window.');
  }
  const doc = pip.document;
  doc.title = 'Captions';
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = $('link[rel="stylesheet"]').href;
  doc.documentElement.lang = 'en';
  doc.body.className = 'pip';
  const list = Object.assign(doc.createElement('div'), { className: 'pip-feed' });
  const jump = Object.assign(doc.createElement('button'), {
    className: 'jump', type: 'button', hidden: true, textContent: $('#jump').textContent,
  });
  list.setAttribute('role', 'log');
  list.setAttribute('aria-label', 'Translated captions');
  list.dataset.placeholder = captionPlaceholder();
  const tools = doc.createElement('div');
  tools.className = 'pip-tools';
  const size = $('#font-size');
  for (const step of [-1, 1]) {
    const button = doc.createElement('button');
    button.textContent = step < 0 ? 'A−' : 'A+';
    button.title = step < 0 ? 'Decrease text size' : 'Increase text size';
    button.setAttribute('aria-label', button.title);
    button.addEventListener('click', () => {
      size.stepUp(step);
      saveFontSize();
    });
    tools.append(button);
  }
  const reader = Object.assign(doc.createElement('div'), { className: 'reader' });
  reader.append(list, jump, tools);
  const panel = Object.assign(doc.createElement('section'), { className: 'assistant', id: 'assistant', hidden: true });
  const toggle = Object.assign(doc.createElement('button'), { type: 'button', textContent: 'Copilot', className: 'pip-copilot', hidden: true });
  toggle.setAttribute('aria-controls', 'assistant');
  toggle.setAttribute('aria-expanded', 'false');
  tools.insertBefore(toggle, tools.lastChild);
  doc.body.append(reader, panel);
  const unmount = copilot.mount(panel, toggle);
  const disconnectSplitter = attachSplitter(panel, 'pipHeight', { pip: true });
  const scroll = followLatest(list, jump);
  pipScroll = scroll;
  link.addEventListener('load', () => {
    scroll.reflow();
    doc.fonts.ready.then(scroll.reflow);
  });
  doc.head.append(link);
  applyFontSize();
  pip.addEventListener('pagehide', () => {
    disconnectSplitter();
    unmount();
    scroll.disconnect();
    pipScroll = null;
    pip = null;
    pipLines.clear();
    $('#pip').setAttribute('aria-pressed', 'false');
  });
  $('#pip').setAttribute('aria-pressed', 'true');
  renderPip();
}

// ── Channels ───────────────────────────────────────────────────────────────

async function startChannel(key) {
  const ch = channels[key];
  if (isRunning(ch) || ch.starting) return;
  const epoch = ++ch.epoch;
  const cancelled = () => ch.epoch !== epoch;
  ch.starting = true;
  setStatus(key, 'starting');
  syncLive();
  let source = null;
  try {
    // The select falls back to an available option when the saved device is gone.
    const choice = field(key, 'source').value || settings[key].source;
    source =
      choice === 'display'
        ? await AudioSource.fromDisplay({ suppressLocalAudioPlayback: settings.muteOriginal })
        : await AudioSource.fromDevice(choice, { voice: key === 'me', rejectCable: key === 'me' });
    if (cancelled()) return source.stop();

    await source.start((pcm, rms, ms) => {
      if (ch.source !== source) return;
      if (ch.realVoice) {
        ch.player.enqueuePcm(pcm, undefined, 0.25);
        setLevel(key, rms);
        return;
      }
      if (source.hearsPage && replaysPlayback(key)) [pcm, rms] = [new ArrayBuffer(pcm.byteLength), 0];
      setLevel(key, rms);
      if (ch.session?.pushAudio(pcm, rms)) ch.sentMs += ms;
    });
    if (cancelled()) return source.stop();

    source.addEventListener('ended', () => stopChannel(key, 'Sharing stopped'));
    ch.source = source;
    startSession(key);
    refreshDevices();
  } catch (error) {
    source?.stop();
    if (!cancelled()) setStatus(key, 'error', mediaErrorMessage(error));
  } finally {
    if (!cancelled()) ch.starting = false;
    syncLive();
  }
}

function startSession(key) {
  const ch = channels[key];
  const old = ch.session;
  const session = new LiveSession({ getUrl: requestSessionUrl, buildSetup: () => buildSetup(key) });
  ch.session = session;
  old?.stop();
  wireSession(key, session);
  session.start();
}

function setRealVoice(on, restart = true) {
  const ch = channels.me;
  if (on === ch.realVoice) return;
  ch.player.flush();
  ch.realVoice = on;
  if (!on && restart && ch.session) startSession('me');
  syncRealVoice();
}

function syncRealVoice() {
  const ch = channels.me;
  const button = $('#real-voice');
  button.disabled = !ch.source || !ch.player.ready;
  button.setAttribute('aria-pressed', String(ch.realVoice));
  button.textContent = ch.realVoice ? 'Back to translation' : 'My real voice';
}

/**
 * Whether translated speech playing now would be translated again by this channel's input: speech in
 * another language, or in its own target language when that is repeated too. It reaches microphones
 * through the speakers and loopback or screen captures through the system mix, and would loop forever,
 * so such inputs get silence while it plays. Speaking over the translation is lost meanwhile.
 */
function replaysPlayback(key) {
  if (key === 'me' && settings.headphones) return false;
  return Object.entries(channels).some(
    ([other, ch]) =>
      ch.player.isPlaying(PLAYBACK_TAIL_S) && (settings.echo || settings[other].target !== settings[key].target),
  );
}

function stopChannel(key, message = '') {
  const ch = channels[key];
  ch.epoch++;
  ch.starting = false;
  ch.session?.stop();
  ch.source?.stop();
  if (key === 'me') setRealVoice(false, false);
  ch.player.close();
  ch.sink = '';
  ch.session = ch.source = null;
  syncRealVoice();
  setLevel(key, 0);
  if (ch.status.state !== 'error' || message) setStatus(key, 'stopped', message);
  syncLive();
}

function wireSession(key, session) {
  const ch = channels[key];
  // Late chunks keep their original run even after a new call starts.
  const runId = copilot.runId;
  const current = () => ch.session === session;
  session.addEventListener('status', ({ detail }) => {
    if (!current()) return;
    if (detail.state === 'error') {
      stopChannel(key);
      setStatus(key, 'error', detail.message);
    } else if (detail.state !== 'stopped') {
      setStatus(key, detail.state, detail.message);
    }
  });
  // Late text from a stopped or rotated session still belongs to the transcript.
  session.addEventListener('transcript', ({ detail }) =>
    transcript.add(key, detail.connId, detail.kind, detail.text, { lang: detail.lang, target: settings[key].target, runId }),
  );
  session.addEventListener('turn', ({ detail }) => transcript.end(key, detail.connId));
  session.addEventListener('closed', ({ detail }) => transcript.end(key, detail.connId));
  session.addEventListener('audio', ({ detail }) => {
    ch.outBytes += (detail.data.length * 3) / 4;
    if (settings[key].listen && current() && !ch.realVoice) ch.player.enqueue(detail.data);
  });
  session.addEventListener('interrupted', () => current() && !ch.realVoice && ch.player.flush());
}

function buildSetup(key) {
  const generationConfig = {
    responseModalities: ['AUDIO'],
    translationConfig: { targetLanguageCode: settings[key].target, echoTargetLanguage: settings.echo },
  };
  if (settings.voice) {
    generationConfig.speechConfig = { voiceConfig: { prebuiltVoiceConfig: { voiceName: settings.voice } } };
  }
  const setup = {
    model: `models/${server.model}`,
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    generationConfig,
  };
  const context = settings.context.trim();
  if (context) setup.systemInstruction = { parts: [{ text: context }] };
  return { setup };
}

async function requestSessionUrl() {
  let response;
  try {
    response = await fetch('/api/token', { method: 'POST' });
  } catch {
    throw new Error('local server unreachable');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.url) {
    const fatal = Boolean(body.fatal);
    throw Object.assign(new Error(body.error || `could not get a token (HTTP ${response.status})`), { fatal, immediate: fatal });
  }
  return body.url;
}

function mediaErrorMessage(error) {
  if (error?.name === 'NotAllowedError') return 'Permission denied or sharing cancelled';
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') return 'Audio device not found';
  if (error?.name === 'NotReadableError') return 'Audio device is in use by another app';
  return error?.message || String(error);
}

function restartSessions() {
  for (const ch of Object.values(channels)) ch.session?.restart();
}

async function startAll() {
  const keys = Object.keys(channels).filter((key) => settings[key].enabled);
  if (!keys.length) {
    showSources(true);
    return toast('Turn on at least one source.');
  }
  if (narrow.matches) showSources(false);
  startedAt = Date.now();
  copilot.reset(Math.max(startedAt, copilot.runId + 1));
  for (const ch of Object.values(channels)) ch.sentMs = ch.outBytes = 0;
  launching = true;
  syncLive();
  // The tab picker first: it needs the click's user activation.
  for (const key of keys) if (launching) await startChannel(key);
  launching = false;
  syncLive();
}

function stopAll() {
  launching = false;
  for (const key of Object.keys(channels)) stopChannel(key);
}

/** `live` is derived: true while any channel runs or starts. */
function syncLive() {
  live = launching || Object.values(channels).some((ch) => isRunning(ch) || ch.starting);
  copilot.render();
  if (live) stoppedAt = 0;
  else if (startedAt && !stoppedAt) stoppedAt = Date.now();
  const button = $('#start');
  button.textContent = live ? 'Stop' : 'Start';
  button.classList.toggle('is-live', live);
  for (const jump of [$('#jump'), pip && $('.jump', pip.document)]) {
    if (jump) jump.textContent = live ? 'Back to live' : 'Jump to latest';
  }
  if (pip) $('.pip-feed', pip.document).dataset.placeholder = captionPlaceholder();
  updateOverview();
  for (const key of Object.keys(channels)) {
    channels[key].card.classList.toggle('is-running', isRunning(channels[key]));
    field(key, 'source').disabled = channels[key].starting;
  }
}

// ── Status, meters, devices ────────────────────────────────────────────────

function setStatus(key, state, message = '') {
  const ch = channels[key];
  ch.status = { state, message };
  const el = $('[data-role="status"]', ch.card);
  const text = {
    stopped: message || (settings[key].enabled ? 'Ready' : 'Off'),
    starting: 'Starting…',
    connecting: 'Connecting…',
    live: `Listening · ${ch.source?.description ?? ''}`,
    reconnecting: `Reconnecting · ${message}`,
    error: message,
  }[state];
  $('.status-text', el).textContent = state === 'live' && field(key, 'source').value !== 'display' ? 'Listening' : text;
  el.title = text;
  el.dataset.state = state;
  updateOverview();
}

function setLevel(key, rms) {
  // Map RMS to a 0–1 bar on a dB scale from -60 to 0 dBFS.
  const level = rms > 0 ? Math.min(1, Math.max(0, (20 * Math.log10(rms) + 60) / 60)) : 0;
  $('[data-role="level"]', channels[key].card).style.transform = `scaleX(${level.toFixed(3)})`;
}

function blockOutput(key, unavailable = false) {
  const ch = channels[key];
  ch.player.close();
  ch.sink = '';
  if (ch.realVoice) stopChannel(key, 'Cable disconnected during My real voice');
  const warning = field(key, 'output-warning');
  warning.textContent = key === 'me'
    ? 'German audio is off. Install or reconnect VB-CABLE, then choose CABLE Input. Allow microphone access to see devices.'
    : 'English audio is off. Connect and select your headphones. Allow microphone access to see devices.';
  if (unavailable) warning.textContent += ' Chrome could not open this output.';
  warning.hidden = false;
  syncRealVoice();
}

async function routeOutput(key) {
  const ch = channels[key];
  const select = field(key, 'output');
  const warning = field(key, 'output-warning');
  const list = outputs.filter(key === 'me' ? isCableSpeaker : (device) => !isCableSpeaker(device));
  const saved = settings[key].output;
  const option = key === 'me' ? new Option('Automatic CABLE Input', 'auto') : new Option('Choose headphones', '');
  const available = list.some((device) => device.deviceId === saved);
  select.replaceChildren(option, ...list.map((device) => new Option(device.label, device.deviceId)));
  if (saved && saved !== 'auto' && !available) select.add(new Option('Saved output unavailable', saved));
  select.value = saved;

  const ordinaryCable = list.filter(({ label }) => /\bCABLE Input\b/i.test(label));
  const sink = key === 'me' && saved === 'auto' && ordinaryCable.length === 1
    ? ordinaryCable[0].deviceId
    : available ? saved : '';
  if (!sink) return blockOutput(key);
  warning.hidden = true;
  if (!ch.source || ch.sink === sink) return;
  if (key === 'me') setRealVoice(false);
  ch.sink = sink;
  const opened = await ch.player.open(sink);
  if (opened && ch.sink === sink) syncRealVoice();
}

async function refreshDevices() {
  const request = ++deviceRefresh;
  let devices = [];
  try {
    devices = await navigator.mediaDevices.enumerateDevices();
  } catch {
    /* no media devices: only screen sharing is offered */
  }
  if (request !== deviceRefresh) return;
  outputs = devices.filter((d) => d.kind === 'audiooutput' && d.label && isPhysicalId(d));
  const labelled = devices.filter((d) => d.kind === 'audioinput' && d.label);
  const options = labelled.map((d) => new Option(d.label, d.deviceId));

  const others = field('others', 'source');
  const inputs = Object.assign(document.createElement('optgroup'), { label: 'Audio input (e.g. BlackHole)' });
  inputs.append(...options.map((o) => o.cloneNode(true)));
  others.replaceChildren(new Option('Shared tab or screen', 'display'), ...(labelled.length ? [inputs] : []));

  const me = field('me', 'source');
  const microphones = labelled.filter((d) => !isCableMic(d) && isPhysicalId(d));
  me.replaceChildren(...(microphones.length
    ? microphones.map((d) => new Option(d.label, d.deviceId))
    : [new Option('Default microphone (after permission)', 'default')]));

  for (const key of Object.keys(channels)) {
    const select = field(key, 'source');
    select.value = settings[key].source;
    if (select.selectedIndex < 0) {
      if (key === 'me' && settings.me.source !== 'default') {
        select.add(new Option('Saved microphone unavailable', settings.me.source));
        select.value = settings.me.source;
      } else {
        const defaultMic = labelled.find((d) => d.deviceId === 'default' && !isCableMic(d));
        const equivalent = microphones.find((d) => defaultMic?.groupId && defaultMic.groupId === d.groupId);
        if (key === 'me' && equivalent) select.value = equivalent.deviceId;
        else select.selectedIndex = 0;
      }
    }
    routeOutput(key);
  }
  updateOverview();
}

// ── Settings & controls ────────────────────────────────────────────────────

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {};
    return {
      ...DEFAULTS,
      ...saved,
      others: { ...DEFAULTS.others, ...saved.others },
      me: { ...DEFAULTS.me, ...saved.me },
    };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

const saveSettings = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));

function fillLanguages(select) {
  const frequent = Object.assign(document.createElement('optgroup'), { label: 'Frequent' });
  frequent.append(...FREQUENT.map((code) => new Option(languageName(code), code)));
  const all = Object.assign(document.createElement('optgroup'), { label: 'All languages' });
  all.append(...Object.entries(LANGUAGES).map(([code, name]) => new Option(name, code)));
  select.replaceChildren(frequent, all);
}

function saveFontSize() {
  settings.fontSize = Number($('#font-size').value);
  saveSettings();
  applyFontSize();
}

function applyFontSize() {
  const size = $('#font-size');
  for (const doc of [document, pip?.document].filter(Boolean)) {
    doc.documentElement.style.setProperty('--text-size', `${settings.fontSize}px`);
  }
  if (pip) {
    $('.pip-tools button:first-child', pip.document).disabled = size.value === size.min;
    $('.pip-tools button:last-child', pip.document).disabled = size.value === size.max;
    pipScroll.reflow();
  }
  feedScroll.reflow();
}

const narrow = matchMedia('(max-width: 840px)');

function showSources(open) {
  $('#sidebar').hidden = !open;
  $('.pane').inert = open && narrow.matches;
  $('#sources').setAttribute('aria-expanded', String(open));
  $('#panel').setAttribute('aria-expanded', String(open));
}

function updateOverview() {
  for (const [key, { status }] of Object.entries(channels)) {
    const { enabled, target } = settings[key];
    const summary = $(`#summary-${key}`);
    const value = !enabled ? 'Off' : status.state === 'error' ? 'Error' : languageName(target);
    summary.textContent = `${LABELS[key]} · ${value}`;
    summary.parentElement.dataset.state = status.state;
  }
  const enabled = Object.values(channels).filter(({ key }) => settings[key].enabled);
  const listening = enabled.some(({ status }) => status.state === 'live');
  const error = enabled.find(({ status }) => status.state === 'error');
  let title = 'Ready to translate';
  let copy = settings.others.enabled && field('others', 'source').value === 'display'
    ? 'Press Start and share a tab or screen with audio to see live translations here.'
    : 'Press Start to translate speech from your selected audio sources.';
  if (live) {
    title = listening ? 'Listening…' : 'Connecting…';
    copy = listening ? 'Your transcript will appear here as people speak.' : 'Waiting for your audio sources.';
  } else if (error) {
    title = 'Check your audio source';
    copy = error.status.message;
  } else if (!enabled.length) {
    title = 'Choose an audio source';
    copy = 'Turn on Meeting or You to start translating.';
  }
  $('#empty').classList.toggle('is-live', listening);
  $('#empty-title').textContent = title;
  $('#empty-copy').textContent = copy;
}

function bindControls() {
  for (const key of Object.keys(channels)) {
    const s = settings[key];
    const enabled = field(key, 'enabled');
    const source = field(key, 'source');
    const target = field(key, 'target');
    const listen = field(key, 'listen');
    const output = field(key, 'output');
    fillLanguages(target);
    target.value = s.target;
    enabled.checked = s.enabled;
    listen.checked = s.listen;
    channels[key].card.classList.toggle('is-disabled', !s.enabled);

    enabled.addEventListener('change', () => {
      s.enabled = enabled.checked;
      saveSettings();
      channels[key].card.classList.toggle('is-disabled', !s.enabled);
      if (live && s.enabled) startChannel(key);
      else if (live) stopChannel(key);
      else setStatus(key, 'stopped');
    });
    source.addEventListener('change', () => {
      s.source = source.value;
      updateOverview();
      saveSettings();
      if (isRunning(channels[key])) {
        stopChannel(key);
        startChannel(key);
      }
    });
    target.addEventListener('change', () => {
      s.target = target.value;
      updateOverview();
      saveSettings();
      channels[key].session?.restart();
    });
    listen.addEventListener('change', () => {
      s.listen = listen.checked;
      saveSettings();
      if (!s.listen && !channels[key].realVoice) channels[key].player.flush();
    });
    output.addEventListener('change', () => {
      s.output = output.value;
      saveSettings();
      routeOutput(key);
    });
    setStatus(key, 'stopped');
  }

  const panel = $('.settings');
  const headphones = $('#headphones');
  headphones.checked = settings.headphones;
  headphones.addEventListener('change', () => {
    settings.headphones = headphones.checked;
    saveSettings();
  });
  const muteOriginal = $('#mute-original');
  muteOriginal.checked = settings.muteOriginal;
  muteOriginal.addEventListener('change', () => {
    settings.muteOriginal = muteOriginal.checked;
    saveSettings();
  });
  $('#real-voice').addEventListener('click', () => {
    const ch = channels.me;
    if (ch.source && ch.player.ready) setRealVoice(!ch.realVoice);
  });
  $('#show-devices').addEventListener('click', async () => {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      await refreshDevices();
    } catch (error) {
      toast(mediaErrorMessage(error));
    } finally {
      stream?.getTracks().forEach((track) => track.stop());
    }
  });
  panel.addEventListener('toggle', () => {
    if (panel.open) panel.scrollIntoView({ block: 'nearest' });
  });
  const context = $('#context');
  const voice = $('#voice');
  const echo = $('#echo');
  const showOriginal = $('#show-original');
  const fontSize = $('#font-size');
  context.value = settings.context;
  voice.value = settings.voice;
  echo.checked = settings.echo;
  showOriginal.checked = settings.showOriginal;
  fontSize.value = settings.fontSize;
  feed.classList.toggle('hide-original', !settings.showOriginal);
  applyFontSize();

  context.addEventListener('change', () => {
    settings.context = context.value;
    saveSettings();
    restartSessions();
  });
  voice.addEventListener('change', () => {
    settings.voice = voice.value;
    saveSettings();
    restartSessions();
  });
  echo.addEventListener('change', () => {
    settings.echo = echo.checked;
    saveSettings();
    restartSessions();
  });
  showOriginal.addEventListener('change', () => {
    settings.showOriginal = showOriginal.checked;
    saveSettings();
    feed.classList.toggle('hide-original', !settings.showOriginal);
    feedScroll.reflow();
  });
  fontSize.addEventListener('input', saveFontSize);

  $('#start').addEventListener('click', () => (live ? stopAll() : startAll()));
  $('#pip').addEventListener('click', togglePip);
  $('#dismiss').addEventListener('click', () => { $('#banner').hidden = true; });
  showSources(!narrow.matches);
  attachSplitter($('#sidebar'), 'sidebarWidth', { sidebar: true });
  attachSplitter($('#assistant'), 'copilotHeight');
  narrow.addEventListener('change', () => showSources(!narrow.matches));
  for (const control of [$('#panel'), $('#sources')]) {
    control.addEventListener('click', () => showSources($('#sidebar').hidden));
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && narrow.matches && !$('#sidebar').hidden) {
      showSources(false);
      $('#sources').focus();
    }
  });
  feed.addEventListener('click', (event) => {
    const button = event.target.closest('.copy-line');
    if (button) copyText($('.seg-text', button.closest('.seg')).textContent, 'Translation copied.');
  });
  $('#copy').addEventListener('click', () => {
    if (!transcript.segments.length) return toast('The transcript is empty.');
    copyText(transcript.toMarkdown(LABELS), 'Transcript copied.');
  });
  $('#export').addEventListener('click', () => {
    if (!transcript.segments.length) return toast('The transcript is empty.');
    downloadMarkdown(transcript.toMarkdown(LABELS), 'transcript');
  });
  $('#clear').addEventListener('click', () => {
    if (!transcript.segments.length || !confirm('Clear the transcript?')) return;
    transcript.clear();
    copilot.reset(copilot.runId);
    for (const el of segmentElements.values()) el.remove();
    segmentElements.clear();
    persistTranscript();
    $('#empty').hidden = false;
    feedScroll.end();
    renderPip();
  });

  navigator.mediaDevices?.addEventListener('devicechange', refreshDevices);
  addEventListener('pagehide', persistTranscript);
  addEventListener('beforeunload', (event) => {
    if (live) event.preventDefault();
  });
}

function downloadMarkdown(text, name) {
  const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
  Object.assign(document.createElement('a'), { href: url, download: `${name}-${stamp}.md` }).click();
  URL.revokeObjectURL(url);
}

async function copyText(text, confirmation) {
  try {
    await navigator.clipboard.writeText(text);
    toast(confirmation);
  } catch {
    toast('Could not copy. Check your clipboard permissions.');
  }
}

let toastTimer = 0;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2600);
}

function banner(message, tone = 'error') {
  const el = $('#banner');
  $('#banner-text').textContent = message;
  el.dataset.tone = tone;
  el.hidden = false;
}

function tick() {
  transcript.sweep();
  if (startedAt) {
    const seconds = Math.floor(((stoppedAt || Date.now()) - startedAt) / 1000);
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = String(seconds % 60).padStart(2, '0');
    $('#elapsed').textContent = h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }
  let inputMin = 0;
  let outputMin = 0;
  for (const ch of Object.values(channels)) {
    inputMin += ch.sentMs / 60_000;
    outputMin += ch.outBytes / OUTPUT_BYTES_PER_MIN;
  }
  const cost = inputMin * PRICE_PER_MIN.input + outputMin * PRICE_PER_MIN.output + copilot.cost;
  const el = $('#cost');
  el.textContent = `$${cost.toFixed(2)} · Only for paid accounts`;
  el.title = `Estimate at paid-tier rates: ${inputMin.toFixed(1)} min of audio sent, ${outputMin.toFixed(1)} min of translated audio received.`;
}

async function init() {
  bindControls();
  transcript.load(JSON.parse(localStorage.getItem(TRANSCRIPT_KEY) || '[]'));
  copilot.reset(transcript.segments.reduce((id, seg) => Number.isSafeInteger(seg.runId) ? Math.max(id, seg.runId) : id, 0));
  // Restore the history in one layout pass, without scrolling for every saved line.
  for (const seg of transcript.segments) paintSegment(appendSegment(seg), seg);
  $('#empty').hidden = segmentElements.size > 0;
  feedScroll.end();
  document.fonts.ready.then(feedScroll.reflow);
  refreshDevices();
  syncLive();
  setInterval(tick, 1000);

  if (!window.isSecureContext) {
    banner('Open the app from http://localhost: on an insecure address the browser blocks the microphone and screen sharing.');
  }
  try {
    server = await (await fetch('/api/config')).json();
  } catch {
    return banner('The local server is not responding. Start it with yarn start.');
  }
  copilot.render();
  $('#model').textContent = server.model === 'gemini-4-live-translate' ? 'Gemini 4 Live Translate' : server.model;
  $('#model').title = server.model;
  if (server.mock) banner('Demo mode · Sample translations, no audio sent to Gemini.', 'info');
  else if (!server.hasKey) banner('GEMINI_API_KEY is missing from the server .env file.');
}

init();
