// Audio in (capture → 16 kHz PCM chunks) and audio out (24 kHz PCM playback).

const CAPTURE_RATE = 16000;
const CHUNK_MS = 100;
const WORKLET_URL = new URL('./pcm-worklet.js', import.meta.url);

const SURFACES = { browser: 'tab', window: 'window', monitor: 'entire screen' };

export class AudioSource extends EventTarget {
  /**
   * @param {MediaStream} stream
   * @param {string} description
   * @param {boolean} hearsPage  whether audio this page plays can reach the capture
   */
  constructor(stream, description, hearsPage) {
    super();
    this.stream = stream;
    this.description = description;
    this.hearsPage = hearsPage;
    this.context = null;
  }

  /** Tab, window or screen shared via the browser picker, with its audio. */
  static async fromDisplay({ suppressLocalAudioPlayback = false } = {}) {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('This browser cannot capture audio from tabs or screens. Use desktop Chrome.');
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({
      // Chrome requires video to offer audio; keep it as cheap as possible.
      video: { frameRate: { max: 1 }, width: { max: 320 }, height: { max: 240 } },
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        suppressLocalAudioPlayback,
        // Keeps this page's own playback out of system audio (Chrome on Windows and macOS).
        restrictOwnAudio: true,
      },
      systemAudio: 'include',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
      preferCurrentTab: false,
    });
    if (!stream.getAudioTracks().length) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error(
        'No audio was shared. Try again and turn on “Also share tab audio” (or “Also share system audio” for the entire screen).',
      );
    }
    const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
    // A shared tab never includes this page; system audio does unless the browser filtered it out.
    const hearsPage = surface !== 'browser' && !stream.getAudioTracks()[0].getSettings().restrictOwnAudio;
    return new AudioSource(stream, SURFACES[surface] ?? 'shared source', hearsPage);
  }

  /**
   * An audio input device: the microphone, or a loopback device such as BlackHole.
   * @param {string} deviceId  '' or 'default' for the system default
   * @param {{ voice: boolean, rejectCable?: boolean }} o
   */
  static async fromDevice(deviceId, { voice, rejectCable = false }) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId && deviceId !== 'default' ? { exact: deviceId } : undefined,
        channelCount: 1,
        echoCancellation: voice,
        noiseSuppression: voice,
        autoGainControl: voice,
      },
    });
    const track = stream.getAudioTracks()[0];
    const label = track?.label.replace(/^(Default|Communications) - /, '');
    if (rejectCable) {
      try {
        if (!label || isCableMic({ label })) {
          throw new Error('Choose your laptop microphone. CABLE Output is only for Google Meet.');
        }
        if (!isPhysicalId({ deviceId })) {
          // Pin the physical mic so a system-default change cannot switch capture to the cable.
          const devices = await navigator.mediaDevices.enumerateDevices();
          const { groupId } = track.getSettings();
          const choices = devices.filter((d) => d.kind === 'audioinput' && isPhysicalId(d) && !isCableMic(d));
          const exact = choices.find((d) => groupId && d.groupId === groupId);
          const named = choices.filter((d) => d.label === label);
          const mic = exact ?? (named.length === 1 ? named[0] : null);
          if (!mic) throw new Error('Show audio devices and choose your laptop microphone.');
          stream.getTracks().forEach((t) => t.stop());
          return await AudioSource.fromDevice(mic.deviceId, { voice, rejectCable });
        }
      } catch (error) {
        stream.getTracks().forEach((t) => t.stop());
        throw error;
      }
    }
    // A microphone hears the speakers, a loopback device the system mix.
    return new AudioSource(stream, label || 'microphone', true);
  }

  /** @param {(pcm: ArrayBuffer, rms: number, ms: number) => void} onChunk */
  async start(onChunk) {
    const audioOnly = new MediaStream(this.stream.getAudioTracks());
    let context = new AudioContext({ sampleRate: CAPTURE_RATE });
    let input;
    try {
      input = context.createMediaStreamSource(audioOnly);
    } catch {
      // Browsers that cannot resample a media stream: capture at the device rate, the worklet resamples.
      await context.close();
      context = new AudioContext();
      input = context.createMediaStreamSource(audioOnly);
    }
    this.context = context;
    await context.audioWorklet.addModule(WORKLET_URL);
    const node = new AudioWorkletNode(context, 'pcm-capture', {
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { targetRate: CAPTURE_RATE, chunkMs: CHUNK_MS },
    });
    node.port.onmessage = ({ data }) => onChunk(data.pcm, data.rms, data.pcm.byteLength / 2 / (CAPTURE_RATE / 1000));
    // The graph must reach the destination to be processed; a muted gain keeps it silent.
    const mute = context.createGain();
    mute.gain.value = 0;
    input.connect(node).connect(mute).connect(context.destination);
    if (context.state === 'suspended') await context.resume();

    for (const track of this.stream.getAudioTracks()) {
      track.addEventListener('ended', () => this.dispatchEvent(new Event('ended')), { once: true });
    }
  }

  stop() {
    this.stream.getTracks().forEach((t) => t.stop());
    this.context?.close().catch(() => {});
    this.context = null;
  }
}

export const isCableMic = ({ label }) => /\bCABLE(?:-[A-Z]+)? Output\b/i.test(label);
export const isCableSpeaker = ({ label }) => /\bCABLE(?:-[A-Z]+)? Input\b/i.test(label);
export const isPhysicalId = ({ deviceId }) => Boolean(deviceId && !['default', 'communications'].includes(deviceId));

/** Gapless playback of base64 16-bit PCM chunks. */
export class PcmPlayer {
  constructor({ onError, maxLagSeconds = 4 }) {
    this.onError = onError;
    this.maxLag = maxLagSeconds;
    this.context = null;
    this.next = 0;
    this.sources = new Set();
  }

  async open(sinkId) {
    this.close();
    if (!isPhysicalId({ deviceId: sinkId })) return;
    let ctx;
    try {
      // Bind the output before any audible node can be connected.
      ctx = new AudioContext({ sinkId });
      this.context = ctx;
      const fail = () => {
        if (this.context !== ctx) return;
        this.close();
        this.onError();
      };
      ctx.addEventListener('error', fail);
      ctx.addEventListener('sinkchange', () => {
        if (ctx.sinkId !== sinkId) fail();
      });
      if (ctx.sinkId !== sinkId) throw new Error('Explicit audio output is unavailable');
      if (ctx.state === 'suspended') await ctx.resume();
      return this.context === ctx;
    } catch {
      if (!ctx || this.context === ctx) {
        this.close();
        this.onError();
      }
      return false;
    }
  }

  get ready() {
    return this.context?.state === 'running';
  }

  enqueue(base64) {
    if (!this.ready) return;
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    this.enqueuePcm(bytes.buffer, 24000);
  }

  enqueuePcm(pcm, rate = CAPTURE_RATE, maxLag = this.maxLag) {
    if (!this.ready) return;
    const ctx = this.context;
    // Falling too far behind live speech is worse than skipping.
    if (this.next - ctx.currentTime > maxLag) this.flush();

    const samples = new Int16Array(pcm, 0, pcm.byteLength >> 1);
    const buffer = ctx.createBuffer(1, samples.length, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) data[i] = samples[i] / 0x8000;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    const at = Math.max(ctx.currentTime + 0.05, this.next);
    source.start(at);
    this.next = at + buffer.duration;
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
  }

  /** Whether speech is playing, or stopped less than `tail` seconds ago. */
  isPlaying(tail = 0) {
    return this.ready && this.next > 0 && this.next + tail > this.context.currentTime;
  }

  flush() {
    for (const s of this.sources) s.stop();
    this.sources.clear();
    this.next = 0;
  }

  close() {
    this.flush();
    const context = this.context;
    this.context = null;
    context?.close().catch(() => {});
  }
}
