"use client";

// The Recorder's audio work, all in the browser (nothing is sent from here):
//   - record from the microphone, or read an uploaded file (Voice Memos .m4a,
//     .mp3, .wav...), as 16 kHz mono sound
//   - cut it into 2-minute WAV pieces (16-bit PCM, about 3.8 MB each): the only
//     format Meta's speech-to-text takes, and small enough for Vercel's 4.5 MB
//     request limit (app/api/recordings/transcribe)
//   - while recording, also keep a normal compressed copy (MediaRecorder),
//     used only when staff choose "Keep the audio"
//
// iPhone: Safari stops the microphone when the screen locks or another app
// opens. A web page cannot prevent that; it asks the screen to stay awake
// (Wake Lock) and, if the microphone stops anyway, keeps what was recorded.

export const RATE = 16_000;
export const PIECE_SECONDS = 120;
export const MAX_RECORD_SECONDS = 60 * 60;
export const MAX_UPLOAD_SECONDS = 30 * 60;
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

const PIECE_SAMPLES = RATE * PIECE_SECONDS;

/** A WAV file (mono, 16-bit, 16 kHz) around these samples. */
export function wavBytes(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(out.buffer);
  const tag = (at: number, text: string) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  tag(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, samples.length * 2, true);
  new Int16Array(out.buffer, 44, samples.length).set(samples);
  return out;
}

/** Sound at `fromRate` to 16 kHz (each new sample is the average of the old ones it covers). */
export function to16k(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === RATE) return input;
  const ratio = fromRate / RATE;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const from = Math.floor(i * ratio);
    const to = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = from; j < to; j++) sum += input[j];
    out[i] = to > from ? sum / (to - from) : input[from] ?? 0;
  }
  return out;
}

const toInt16 = (input: Float32Array) => {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
};

/** Collects 16 kHz sound and hands out full 2-minute pieces; flush() gives the last, shorter one. */
export class PieceCutter {
  private buffer = new Int16Array(PIECE_SAMPLES);
  private filled = 0;
  total = 0;
  constructor(private readonly onPiece: (wav: Uint8Array) => void) {}

  push(sound16k: Float32Array): void {
    const samples = toInt16(sound16k);
    this.total += samples.length;
    let at = 0;
    while (at < samples.length) {
      const take = Math.min(PIECE_SAMPLES - this.filled, samples.length - at);
      this.buffer.set(samples.subarray(at, at + take), this.filled);
      this.filled += take;
      at += take;
      if (this.filled === PIECE_SAMPLES) {
        this.onPiece(wavBytes(this.buffer.slice()));
        this.filled = 0;
      }
    }
  }

  /** The last piece (half a second or more), if any. */
  flush(): void {
    if (this.filled >= RATE / 2) this.onPiece(wavBytes(this.buffer.slice(0, this.filled)));
    this.filled = 0;
  }

  get seconds(): number {
    return this.total / RATE;
  }
}

type AudioContextClass = typeof AudioContext;
const contextClass = (): AudioContextClass | null =>
  typeof window === "undefined" ? null : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextClass }).webkitAudioContext ?? null);

/** An AudioContext at 16 kHz when the browser allows it (then it resamples for us), else its own rate. */
function newContext(): AudioContext {
  const Context = contextClass();
  if (!Context) throw new Error("This browser cannot record sound.");
  try {
    return new Context({ sampleRate: RATE });
  } catch {
    return new Context();
  }
}

/** The worklet: passes each block of sound (channels averaged) to the page. */
const WORKLET = `
class CwRecorderTap extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input.length) {
      const out = new Float32Array(input[0].length);
      for (const channel of input) for (let i = 0; i < out.length; i++) out[i] += channel[i] / input.length;
      this.port.postMessage(out, [out.buffer]);
    }
    return true;
  }
}
registerProcessor("cw-recorder-tap", CwRecorderTap);
`;

export type LiveRecording = {
  /** Stops (the last piece goes out) and gives the compressed copy, if the browser made one. */
  stop: () => Promise<Blob | null>;
};

/**
 * Starts recording. Must be called from a tap (iPhone). `onStopped` comes
 * when the microphone stopped by itself (screen locked, another app, call).
 */
export async function startRecording(input: { onPiece: (wav: Uint8Array) => void; onSeconds: (seconds: number) => void; onStopped: (why: string) => void }): Promise<LiveRecording> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot use the microphone.");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  const context = newContext();
  await context.resume();
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
  try {
    await context.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const source = context.createMediaStreamSource(stream);
  const tap = new AudioWorkletNode(context, "cw-recorder-tap");
  const silent = context.createGain();
  silent.gain.value = 0;
  source.connect(tap);
  tap.connect(silent);
  silent.connect(context.destination);

  const cutter = new PieceCutter(input.onPiece);
  let lastSecond = -1;
  tap.port.onmessage = (event: MessageEvent<Float32Array>) => {
    cutter.push(to16k(event.data, context.sampleRate));
    const seconds = Math.floor(cutter.seconds);
    if (seconds !== lastSecond) {
      lastSecond = seconds;
      input.onSeconds(seconds);
    }
  };

  // The compressed copy, for "Keep the audio". Safari makes mp4, Chrome webm.
  let recorder: MediaRecorder | null = null;
  const parts: Blob[] = [];
  if (typeof MediaRecorder !== "undefined") {
    const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find((t) => MediaRecorder.isTypeSupported?.(t));
    try {
      recorder = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 64_000 } : undefined);
      recorder.ondataavailable = (event) => event.data.size && parts.push(event.data);
      recorder.start(10_000);
    } catch {
      recorder = null;
    }
  }

  let stopped = false;
  const finish = async (): Promise<Blob | null> => {
    if (stopped) return null;
    stopped = true;
    tap.port.onmessage = null;
    cutter.flush();
    const copy = await new Promise<Blob | null>((resolve) => {
      if (!recorder || recorder.state === "inactive") return resolve(parts.length ? new Blob(parts, { type: parts[0].type }) : null);
      recorder.onstop = () => resolve(parts.length ? new Blob(parts, { type: recorder?.mimeType || parts[0].type }) : null);
      try {
        recorder.stop();
      } catch {
        resolve(null);
      }
    });
    stream.getTracks().forEach((track) => track.stop());
    source.disconnect();
    tap.disconnect();
    await context.close().catch(() => {});
    return copy;
  };

  // The microphone stopped by itself: the iPhone locked, a call came in, or another app took it.
  const stoppedBySystem = (why: string) => {
    if (!stopped) input.onStopped(why);
  };
  for (const track of stream.getAudioTracks()) {
    track.addEventListener("ended", () => stoppedBySystem("The microphone stopped (the screen locked, a call came in, or another app took it)."));
  }
  context.addEventListener("statechange", () => {
    if (context.state !== "running" && !stopped) stoppedBySystem("Recording stopped when the screen locked or the app was left.");
  });

  return { stop: finish };
}

/** How long an audio file plays, in seconds (read from the file before it is unpacked). null when the browser can't tell. */
export function fileSeconds(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const audio = document.createElement("audio");
    const url = URL.createObjectURL(file);
    const done = (value: number | null) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    audio.preload = "metadata";
    audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) ? audio.duration : null);
    audio.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
    audio.src = url;
  });
}

/** An uploaded audio file to 2-minute WAV pieces. Gives the length in seconds. */
export async function filePieces(file: File, onPiece: (wav: Uint8Array) => void): Promise<number> {
  const context = newContext();
  try {
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    const mono = new Float32Array(decoded.length);
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const channel = decoded.getChannelData(c);
      for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / decoded.numberOfChannels;
    }
    const cutter = new PieceCutter(onPiece);
    cutter.push(to16k(mono, decoded.sampleRate));
    cutter.flush();
    return Math.round(cutter.seconds);
  } finally {
    await context.close().catch(() => {});
  }
}

/** Asks the screen to stay on while recording. Gives a function that lets it sleep again. Does nothing where not supported. */
export async function keepScreenOn(): Promise<() => void> {
  type Lock = { release: () => Promise<void> };
  const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<Lock> } };
  if (!nav.wakeLock) return () => {};
  let lock: Lock | null = null;
  let on = true;
  const ask = async () => {
    try {
      lock = await nav.wakeLock!.request("screen");
    } catch {
      lock = null;
    }
  };
  // The lock goes when the page is hidden; ask again when it comes back.
  const back = () => {
    if (on && document.visibilityState === "visible") void ask();
  };
  await ask();
  document.addEventListener("visibilitychange", back);
  return () => {
    on = false;
    document.removeEventListener("visibilitychange", back);
    void lock?.release().catch(() => {});
  };
}
