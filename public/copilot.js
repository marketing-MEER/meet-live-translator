import { languageName } from './languages.js';

const TITLES = {
  reply: 'Suggested reply', alternative: 'Alternative reply', catchup: 'Last two minutes',
  summary: 'Summary', actions: 'Action items', notes: 'Meeting notes', explain: 'Explanation', ask: 'Answer',
};

// Keep one version of each utterance. Prefer the original so translation errors do not compound.
export function contextFor(segments, runId, action) {
  const full = ['summary', 'notes', 'actions', 'ask'].includes(action);
  const limit = full ? 96000 : 12000;
  const latest = action === 'catchup'
    ? segments.reduce((t, seg) => seg.runId === runId ? Math.max(t, seg.updatedAt) : t, 0)
    : 0;
  let text = '';
  let truncated = false;
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    if (!runId || seg.runId !== runId) continue;
    const words = seg.original.trim() || seg.translation.trim();
    if (!words) continue;
    if (action === 'catchup' && latest - seg.updatedAt > 120000) continue;
    const line = `${seg.speaker === 'me' ? 'You' : 'Meeting'}: ${words}`;
    if (text.length + line.length + (text ? 1 : 0) > limit) {
      if (!text) text = line.slice(0, limit);
      truncated = true;
      break;
    }
    text = text ? line + '\n' + text : line;
  }
  return { text, truncated };
}

// The main window and floating captions share one answer and one request in flight.
export function createCopilot({ transcript, settings, isLive, isDemo, download }) {
  const views = new Map();
  const main = document.querySelector('#assistant');
  let runId = 0;
  let cost = 0;
  let result = null;
  let pending = null;
  let timer = null;
  let lastSummary = '';

  function stopRefresh() {
    clearInterval(timer);
    timer = null;
    lastSummary = '';
  }

  function cancel() {
    pending?.abort();
    pending = null;
    stopRefresh();
  }

  function reset(id) {
    cancel();
    if (runId !== id) cost = 0;
    runId = id;
    result = null;
    for (const panel of views.keys()) {
      panel.querySelector('.question').value = '';
      panel.querySelector('.answer').textContent = '';
      panel.querySelector('.assistant-result').hidden = true;
    }
    render();
  }

  function render() {
    if (!isLive()) stopRefresh();
    for (const panel of views.keys()) {
      if (panel.hidden) continue;
      const find = (selector) => panel.querySelector(selector);
      const { action, text, error, truncated, language } = result ?? {};
      const reply = action === 'reply' || action === 'alternative';
      find('.assistant-scope').textContent = isDemo() ? 'Demo · Sample answers'
        : action === 'explain' ? 'Selected text' : 'Latest session';
      find('.assistant-hint').textContent = isDemo() ? 'Sample answers only. Nothing is sent to Gemini.'
        : 'Copilot sends transcript text to Gemini via this server. Check answers before sharing.';
      for (const el of panel.querySelectorAll('[data-action], .pip-actions, .assistant-form button')) {
        el.disabled = Boolean(pending);
        if (el.dataset.action) el.setAttribute('aria-pressed', String(el.dataset.action === (reply ? 'reply' : action)));
      }
      find('.assistant-result').hidden = !result;
      if (!result) continue;
      find('.result-head strong').textContent = [TITLES[action], languageName(language), truncated ? 'Partial context' : ''].filter(Boolean).join(' · ');
      const answer = find('.answer');
      const value = pending ? 'Thinking…' : error || text;
      const changed = answer.textContent !== value;
      if (changed) {
        answer.textContent = value;
        answer.scrollTop = 0;
        panel.scrollTop = 0;
      }
      answer.classList.toggle('failed', Boolean(error));
      find('.copy-answer').hidden = !text;
      find('.save-notes').hidden = !text || action !== 'notes';
      find('[data-action="alternative"]').hidden = !text || !reply;
      find('.cancel-answer').hidden = !pending;
      find('.auto-label').hidden = !isLive() || action !== 'summary' || !text;
      find('.auto-summary').checked = Boolean(timer);
      // A compact panel may only fit the controls. Reveal the start of each new answer.
      if (changed && panel.classList.contains('is-sized')) {
        const bounds = panel.getBoundingClientRect();
        if (answer.getBoundingClientRect().top + 36 > bounds.bottom) {
          panel.scrollTop = find('.assistant-result').getBoundingClientRect().top - bounds.top - 6;
        }
      }
    }
  }

  async function run(action, detail = '', refresh = false) {
    if (pending) return;
    if (!refresh) stopRefresh();
    const language = ['reply', 'alternative'].includes(action) ? settings.me.target : settings.others.target;
    const context = action === 'explain'
      ? { text: detail.slice(0, 2000), truncated: detail.length > 2000 }
      : contextFor(transcript.segments, runId, action);
    if (refresh && context.text === lastSummary) return;
    result = { action, language, truncated: context.truncated };
    if (!context.text) {
      result.error = 'Waiting for transcript text. Start a session or explain a saved line.';
      render();
      return;
    }
    const request = new AbortController();
    pending = request;
    render();
    try {
      const response = await fetch('/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, language, transcript: context.text, detail: action === 'explain' ? undefined : detail }),
        signal: request.signal,
      });
      const body = await response.json();
      if (pending !== request) return;
      if (!response.ok || !body.text) {
        result.error = body.error || 'Copilot could not answer. Try again.';
        stopRefresh();
      } else {
        result.text = body.text;
        if (Number.isFinite(body.cost)) cost += body.cost;
        if (action === 'summary') lastSummary = context.text;
      }
    } catch {
      if (pending !== request) return;
      result.error = 'Could not reach Copilot. Check your connection and try again.';
      stopRefresh();
    } finally {
      if (pending === request) {
        pending = null;
        render();
      }
    }
  }

  function show(panel, open) {
    panel.hidden = !open;
    const toggle = views.get(panel);
    toggle.setAttribute('aria-expanded', String(open));
    if (![...views.keys()].some((el) => !el.hidden)) stopRefresh();
    render();
  }

  function mount(panel, toggle) {
    views.set(panel, toggle);
    panel.append(document.querySelector('#tpl-assistant').content.cloneNode(true));
    const find = (selector) => panel.querySelector(selector);
    if (panel !== main) {
      // A single row leaves room for captions even at the default PiP height.
      const actions = document.createElement('select');
      actions.className = 'pip-actions';
      actions.setAttribute('aria-label', 'Copilot actions');
      actions.add(new Option('Actions', ''));
      for (const button of panel.querySelectorAll('.assistant-actions button')) {
        actions.add(new Option(button.textContent, button.dataset.action));
      }
      actions.addEventListener('change', () => {
        if (actions.value) run(actions.value);
        actions.value = '';
      });
      find('.assistant-actions').remove();
      find('.assistant-head h2').replaceWith(actions);
      find('.assistant-scope').after(find('.assistant-form'));
      find('.question').placeholder = isDemo() ? 'Ask Copilot (demo)…' : 'Ask Copilot…';
    }
    toggle.addEventListener('click', () => show(panel, panel.hidden));
    find('.assistant-close').addEventListener('click', () => {
      show(panel, false);
      toggle.focus();
    });
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') find('.assistant-close').click();
    });
    panel.addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      if (action) run(action, action === 'alternative' ? result.text.slice(0, 2000) : '');
    });
    find('.assistant-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const question = find('.question').value.trim();
      if (question) run('ask', question);
    });
    find('.cancel-answer').addEventListener('click', () => reset(runId));
    find('.save-notes').addEventListener('click', () => download(result.text, 'meeting-notes'));
    find('.copy-answer').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const view = panel.ownerDocument.defaultView;
      try {
        await view.navigator.clipboard.writeText(result.text);
        button.textContent = 'Copied';
      } catch {
        button.textContent = 'Copy failed';
      }
      view.setTimeout(() => { button.textContent = 'Copy'; }, 1800);
    });
    find('.auto-summary').addEventListener('change', (event) => {
      if (event.target.checked) {
        timer = setInterval(() => run('summary', '', true), 120000);
      } else stopRefresh();
      render();
    });
    return () => {
      show(panel, false);
      views.delete(panel);
    };
  }

  mount(main, document.querySelector('#copilot'));
  return {
    mount, reset, render,
    get cost() { return cost; },
    get runId() { return runId; },
    explain(excerpt) {
      if (!excerpt) return;
      cancel();
      show(main, true);
      run('explain', excerpt);
    },
  };
}
