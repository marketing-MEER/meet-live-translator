// Native Chrome capture, worklets and scheduling, with deterministic sink names.
// Map synthetic sinks to Chrome's silent output so no physical device is needed.
export async function installMeetDevices(page) {
  await page.addInitScript(() => {
    const devices = [
      { kind: 'audiooutput', deviceId: 'virtual-cable', label: 'CABLE Input (VB-Audio Virtual Cable)' },
      { kind: 'audiooutput', deviceId: 'headphones', label: 'Bluetooth Headphones' },
      { kind: 'audioinput', deviceId: 'cable-loopback', label: 'CABLE Output (VB-Audio Virtual Cable)' },
    ];
    const media = navigator.mediaDevices;
    const enumerate = media.enumerateDevices.bind(media);
    media.enumerateDevices = async () => [...await enumerate(), ...devices];
    const disconnected = new Map();
    window.removeMeetDevice = (id) => {
      const index = devices.findIndex((device) => device.deviceId === id);
      if (index < 0) return;
      disconnected.set(id, devices.splice(index, 1)[0]);
      media.dispatchEvent(new Event('devicechange'));
    };
    window.restoreMeetDevice = (id) => {
      devices.push(disconnected.get(id));
      disconnected.delete(id);
      media.dispatchEvent(new Event('devicechange'));
    };
    const stats = window.meetAudio = {};
    const contexts = new Map();
    window.failMeetDevice = (id) => contexts.get(id).dispatchEvent(new Event('error'));
    const NativeContext = window.AudioContext;
    window.AudioContext = class extends NativeContext {
      constructor(options) {
        const id = options?.sinkId;
        super(typeof id === 'string' ? { ...options, sinkId: { type: 'none' } } : options);
        this.testSink = id;
        if (typeof id !== 'string') return;
        contexts.set(id, this);
        const info = stats[id] ??= { chunks: 0, raw: 0, translated: 0, maxLagMs: 0, maxGapMs: 0, lastAt: 0, overlaps: 0 };
        const queued = new Map();
        const create = this.createBufferSource.bind(this);
        this.createBufferSource = () => {
          const source = create();
          const start = source.start.bind(source);
          source.start = (when) => {
            const now = performance.now();
            if (info.lastAt) info.maxGapMs = Math.max(info.maxGapMs, now - info.lastAt);
            info.lastAt = now;
            info.chunks++;
            const kind = source.buffer.sampleRate === 16000 ? 'raw' : 'translated';
            info[kind]++;
            info.maxLagMs = Math.max(info.maxLagMs, (when - this.currentTime) * 1000);
            if ([...queued.values()].some((value) => value !== kind)) info.overlaps++;
            queued.set(source, kind);
            source.addEventListener('ended', () => queued.delete(source), { once: true });
            start(when);
          };
          const stop = source.stop.bind(source);
          source.stop = (...args) => {
            queued.delete(source);
            return stop(...args);
          };
          return source;
        };
      }

      get sinkId() {
        return this.testSink ?? super.sinkId;
      }
    };
    const sockets = new Set();
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        sockets.add(this);
        this.addEventListener('close', () => sockets.delete(this), { once: true });
      }
    };
    window.dropMeetSockets = () => {
      const count = sockets.size;
      for (const socket of sockets) socket.close(4000, 'test disconnect');
      return count;
    };
  });
}
