// The sidebar grows to the right. Copilot grows up from the bottom of either window.
export function attachSplitter(panel, key, { sidebar = false, pip = false } = {}) {
  const doc = panel.ownerDocument;
  const container = panel.parentElement;
  const header = container.querySelector(':scope > .pane-head');
  const handle = doc.createElement('div');
  const label = sidebar ? 'Resize sidebar' : 'Resize Copilot';
  handle.className = 'splitter';
  handle.tabIndex = 0;
  handle.title = label + ' · Drag or use arrow keys · Double-click to reset';
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-label', label);
  handle.setAttribute('aria-controls', panel.id);
  handle.setAttribute('aria-orientation', sidebar ? 'vertical' : 'horizontal');
  if (sidebar) panel.after(handle);
  else panel.before(handle);

  const storageKey = 'live-translate:' + key;
  let preferred = Number(localStorage.getItem(storageKey)) || 0;
  let drag = null;
  let min, max;
  const size = () => sidebar ? panel.offsetWidth : panel.offsetHeight;
  const pointer = (event) => sidebar ? event.clientX : -event.clientY;
  const clamp = (value) => Math.max(min, Math.min(max, value));

  function apply() {
    panel.classList.toggle('is-sized', Boolean(preferred));
    panel.style.setProperty('--panel-size', preferred ? clamp(preferred) + 'px' : '');
  }

  // A smaller window temporarily limits a saved size. Restore it as space returns.
  function measure() {
    if (sidebar) {
      min = 284;
      max = Math.max(min, Math.min(560, container.clientWidth - 420));
    } else {
      const room = container.clientHeight - (header?.offsetHeight ?? 0);
      max = Math.max(0, room - Math.min(pip ? 52 : 120, Math.floor(room * 0.4)));
      min = Math.min(max, pip ? 54 : 124);
    }
    apply();
    handle.setAttribute('aria-valuemin', min);
    handle.setAttribute('aria-valuemax', max);
    handle.setAttribute('aria-valuenow', clamp(size()));
    handle.setAttribute('aria-valuetext', size() + ' pixels');
  }

  function save() {
    if (preferred) localStorage.setItem(storageKey, preferred);
    else localStorage.removeItem(storageKey);
  }

  function reset() {
    preferred = 0;
    apply();
    save();
  }

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || drag) return;
    handle.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, start: pointer(event), size: size(), previous: preferred };
    handle.classList.add('dragging');
  });
  handle.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    preferred = clamp(Math.round(drag.size + pointer(event) - drag.start));
    apply();
  });
  handle.addEventListener('pointercancel', () => {
    if (drag) {
      preferred = drag.previous;
      apply();
    }
  });
  handle.addEventListener('lostpointercapture', (event) => {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    handle.classList.remove('dragging');
    save();
  });
  handle.addEventListener('dblclick', reset);
  handle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 40 : 10;
    const keys = sidebar ? { ArrowLeft: -step, ArrowRight: step } : { ArrowDown: -step, ArrowUp: step };
    if (event.key === 'Enter') return reset();
    if (event.key === 'Home') preferred = min;
    else if (event.key === 'End') preferred = max;
    else if (Object.hasOwn(keys, event.key)) preferred = clamp(size() + keys[event.key]);
    else return;
    event.preventDefault();
    apply();
    save();
  });

  const observer = new doc.defaultView.ResizeObserver(measure);
  observer.observe(container);
  observer.observe(panel);
  if (header) observer.observe(header);
  measure();
  return () => observer.disconnect();
}
