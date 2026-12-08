"use client";

// Drive mode's ears: the microphone stays open for the whole drive (iPhone
// may ask for it again if it is closed and opened), and each listen() gives
// back what was said as a 16 kHz WAV, ready for Meta's speech-to-text
// (/api/recordings/transcribe, the Recorder's). Sound is only kept while
// listen() is waiting, never while Muse speaks, so Muse never hears itself.
//
// When someone stopped talking: the sound level is compared with the room's
// own noise (the car), learned while nobody talks. Speech = clearly louder
// than that; the turn ends after SILENCE_MS of quiet, or MAX_TURN_MS.

import { RATE, to16k, wavBytes } from "@/app/components/recorder/audio";

const SILENCE_MS = 1100;
const MAX_TURN_MS = 15_000;
/** Nobody said anything for this long: listen() gives null and is called again. */
const WAIT_MS = 20_000;
const PRE_ROLL_MS = 300;
const MIN_SPEECH_MS = 250;

const WORKLET = `
class CwDriveTap extends AudioWorkletProcessor {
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
registerProcessor("cw-drive-tap", CwDriveTap);
`;

type Waiting = {
  resolve: (wav: Uint8Array | null) => void;
  chunks: Float32Array[];
  preRoll: Float32Array[];
  speechMs: number;
  quietMs: number;
  totalMs: number;
  started: boolean;
};

export type Ears = {
  /** What was said next, as WAV; null when nobody talked for a while or it was stopped. */
  listen: () => Promise<Uint8Array | null>;
  /** Ends a listen() now (it gives null). */
  cancel: () => void;
  close: () => Promise<void>;
  /** 0–1, for the screen's level ring. */
  level: () => number;
};

/** Opens the microphone. Call it from a tap (iPhone). `onStopped`: the system took the microphone (screen locked, a call). */
export async function openEars(onStopped: (why: string) => void): Promise<Ears> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot use the microphone.");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) throw new Error("This browser cannot use the microphone.");
  let context: AudioContext;
  try {
    context = new Context({ sampleRate: RATE });
  } catch {
    context = new Context();
  }
  await context.resume();
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
  try {
    await context.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const source = context.createMediaStreamSource(stream);
  const tap = new AudioWorkletNode(context, "cw-drive-tap");
  const mute = context.createGain();
  mute.gain.value = 0;
  source.connect(tap);
  tap.connect(mute);
  mute.connect(context.destination);

  let floor = 0.01;
  let lastLevel = 0;
  let waiting: Waiting | null = null;
  let closed = false;

  const finish = (wav: Uint8Array | null) => {
    const current = waiting;
    waiting = null;
    current?.resolve(wav);
  };

  tap.port.onmessage = (event: MessageEvent<Float32Array>) => {
    const block = to16k(event.data, context.sampleRate);
    if (!block.length) return;
    let sum = 0;
    for (let i = 0; i < block.length; i++) sum += block[i] * block[i];
    const rms = Math.sqrt(sum / block.length);
    lastLevel = Math.min(1, rms * 12);
    const ms = (block.length / RATE) * 1000;
    const loud = Math.max(0.018, floor * 3);

    if (!waiting) {
      floor = floor * 0.97 + rms * 0.03;
      return;
    }
    const turn = waiting;
    turn.totalMs += ms;
    if (!turn.started) {
      // Nobody is talking yet: learn the car's noise, keep a little sound from just before.
      if (rms < loud) floor = floor * 0.97 + rms * 0.03;
      turn.preRoll.push(block);
      let kept = turn.preRoll.reduce((all, piece) => all + piece.length, 0);
      while (kept > (RATE * PRE_ROLL_MS) / 1000 && turn.preRoll.length > 1) kept -= turn.preRoll.shift()!.length;
      turn.speechMs = rms >= loud ? turn.speechMs + ms : Math.max(0, turn.speechMs - ms / 2);
      if (turn.speechMs >= MIN_SPEECH_MS) {
        turn.started = true;
        turn.chunks.push(...turn.preRoll);
        turn.preRoll = [];
        turn.totalMs = 0;
      } else if (turn.totalMs >= WAIT_MS) {
        finish(null);
      }
      return;
    }
    turn.chunks.push(block);
    turn.quietMs = rms < loud * 0.7 ? turn.quietMs + ms : 0;
    if (turn.quietMs >= SILENCE_MS || turn.totalMs >= MAX_TURN_MS) {
      const length = turn.chunks.reduce((all, piece) => all + piece.length, 0);
      const samples = new Int16Array(length);
      let at = 0;
      for (const piece of turn.chunks) {
        for (let i = 0; i < piece.length; i++) samples[at + i] = Math.max(-32768, Math.min(32767, Math.round(piece[i] * 32767)));
        at += piece.length;
      }
      finish(wavBytes(samples));
    }
  };

  const stoppedBySystem = (why: string) => {
    if (closed) return;
    finish(null);
    onStopped(why);
  };
  for (const track of stream.getAudioTracks()) track.addEventListener("ended", () => stoppedBySystem("The microphone stopped (the screen locked, a call came in, or another app took it)."));
  context.addEventListener("statechange", () => {
    if (context.state !== "running") stoppedBySystem("Drive mode stopped when the screen locked or the app was left.");
  });

  return {
    listen: () =>
      new Promise<Uint8Array | null>((resolve) => {
        finish(null);
        if (closed) return resolve(null);
        waiting = { resolve, chunks: [], preRoll: [], speechMs: 0, quietMs: 0, totalMs: 0, started: false };
      }),
    cancel: () => finish(null),
    level: () => lastLevel,
    close: async () => {
      if (closed) return;
      closed = true;
      finish(null);
      tap.port.onmessage = null;
      stream.getTracks().forEach((track) => track.stop());
      source.disconnect();
      tap.disconnect();
      await context.close().catch(() => {});
    },
  };
}
