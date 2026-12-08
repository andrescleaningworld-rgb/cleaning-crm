"use client";

// Muse's speaking voice: the browser's own speech (speechSynthesis). Free, and
// nothing is sent to any other company; the device speaks the words itself.
// Only how Muse sounds: what Muse says is never changed (the words are only
// made sayable, e.g. dates as words, no ** marks or emoji).
//
// A natural female voice, by name, with fallbacks, because every device has
// its own voices:
//   English: Samantha (iPhone/Mac), Microsoft Aria / Jenny / Ava (Windows,
//            Edge), Google US English (Chrome), Microsoft Zira, then others.
//   Spanish: Paulina / Mónica (iPhone/Mac), Microsoft Dalia / Paloma / Elvira
//            (Windows), Google español (Chrome), then any Spanish voice that
//            is not a known male one.
// The owner can pick a first choice per language (Settings -> Muse's voice);
// a device without that voice uses the list above.
//
// Settings: /api/muse-voice (the owner's voice, and this person's "Read
// replies aloud", off by default).

import { spokenLine, type Language } from "@/lib/assistant/speak";

export type VoiceSettings = { enVoice: string; esVoice: string; speed: number };
type Loaded = { voice: VoiceSettings; readAloud: boolean; isOwner: boolean };

const DEFAULTS: Loaded = { voice: { enVoice: "", esVoice: "", speed: 100 }, readAloud: false, isOwner: false };

/** First match wins. Matched against the voice's name and its id (Android names voices by id). */
export const FEMALE_VOICES: Record<Language, string[]> = {
  en: [
    "samantha",
    "microsoft aria",
    "microsoft jenny",
    "microsoft ava",
    "google us english",
    "en-us-x-sfg",
    "en-us-x-tpc",
    "microsoft zira",
    "ava",
    "allison",
    "susan",
    "karen",
    "moira",
    "tessa",
    "serena",
    "victoria",
    "google uk english female",
  ],
  es: [
    "paulina",
    "mónica",
    "monica",
    "marisol",
    "microsoft dalia",
    "microsoft paloma",
    "microsoft elvira",
    "microsoft sabina",
    "microsoft helena",
    "microsoft ximena",
    "google español de estados unidos",
    "google español",
    "es-us-x-sfb",
    "es-es-x-eea",
  ],
};

/** Never picked by the last fallback. */
const MALE = ["daniel", "alex", "fred", "david", "mark", "guy", "tom", "aaron", "arthur", "rishi", "jorge", "diego", "juan", "pablo", "raul", "raúl", "alvaro", "álvaro", "carlos", "andrew", "brian", "eric", "christopher", "roger", "steffan", "jaime"];

let loaded: Promise<Loaded> | null = null;
let current: Loaded = DEFAULTS;

/** This person's voice settings, once per page (again after a Settings change). Never throws. */
export function loadVoiceSettings(force = false): Promise<Loaded> {
  if (loaded && !force) return loaded;
  loaded = fetch("/api/muse-voice", { cache: "no-store" })
    .then((response) => response.json())
    .then((data: Partial<Loaded> & { success?: boolean }) => {
      current = data.success ? { voice: { ...DEFAULTS.voice, ...(data.voice ?? {}) }, readAloud: data.readAloud === true, isOwner: data.isOwner === true } : DEFAULTS;
      return current;
    })
    .catch(() => DEFAULTS);
  return loaded;
}

export const speechAvailable = () => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

/** The device's voices; some browsers list them only after a moment. */
export function deviceVoices(): Promise<SpeechSynthesisVoice[]> {
  if (!speechAvailable()) return Promise.resolve([]);
  const now = window.speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => resolve(window.speechSynthesis.getVoices());
    window.speechSynthesis.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1500);
  });
}

const inLanguage = (voice: SpeechSynthesisVoice, language: Language) => voice.lang.toLowerCase().replace("_", "-").startsWith(language);
const named = (voice: SpeechSynthesisVoice, wanted: string) => `${voice.name} ${voice.voiceURI}`.toLowerCase().includes(wanted);

/** The voice to use: the owner's choice, else the female list, else a voice in the language that is not a known male one. */
export function pickVoice(voices: SpeechSynthesisVoice[], language: Language, chosen = ""): SpeechSynthesisVoice | null {
  const mine = voices.filter((voice) => inLanguage(voice, language));
  if (chosen) {
    const exact = voices.find((voice) => voice.name.startsWith(chosen));
    if (exact) return exact;
  }
  for (const wanted of FEMALE_VOICES[language]) {
    const found = mine.find((voice) => named(voice, wanted));
    if (found) return found;
  }
  return mine.find((voice) => !MALE.some((male) => voice.name.toLowerCase().includes(male))) ?? mine[0] ?? null;
}

/** Spanish when the words look Spanish (for replies that don't say). */
export function looksSpanish(text: string): boolean {
  const words = text.toLowerCase();
  if (/[ñ¿¡]/.test(words)) return true;
  const hits = (words.match(/\b(que|para|las|los|una|está|esta|cuenta|cuentas|visita|queja|hoy|sí|también|puedes|tienes|aquí)\b/g) ?? []).length;
  return hits >= 3;
}

/** Sayable pieces of about one sentence: long text in one piece gets cut off in Chrome. */
function pieces(text: string, language: Language): string[] {
  const clean = text
    .split("\n")
    .map((line) => spokenLine(line.replace(/\*\*/g, ""), language))
    .filter(Boolean)
    .join(". ");
  const out: string[] = [];
  let piece = "";
  for (const sentence of clean.match(/[^.!?]+[.!?]*/g) ?? []) {
    if ((piece + sentence).length > 220 && piece) {
      out.push(piece.trim());
      piece = "";
    }
    piece += sentence;
  }
  if (piece.trim()) out.push(piece.trim());
  return out;
}

/* ---------- Who is speaking (for the 🔊 buttons) ---------- */

let speakingId = "";
const listeners = new Set<() => void>();
const tell = (id: string) => {
  speakingId = id;
  listeners.forEach((listener) => listener());
};
export const nowSpeaking = () => speakingId;
export function onSpeakingChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function stopSpeaking(): void {
  if (speechAvailable()) window.speechSynthesis.cancel();
  tell("");
}

/**
 * iPhone speaks only after a tap. Called from the tap that asks Muse (Ask,
 * Summary), so the reply can be read aloud when it arrives.
 */
export function unlockSpeech(): void {
  if (!speechAvailable() || speakingId) return;
  const silent = new SpeechSynthesisUtterance(" ");
  silent.volume = 0;
  window.speechSynthesis.speak(silent);
}

/** Reads text aloud (stops anything already speaking). id: which 🔊 button shows "Stop". */
export async function speak(text: string, language: Language, id = "muse"): Promise<void> {
  if (!speechAvailable() || !text.trim()) return;
  window.speechSynthesis.cancel();
  const [{ voice: settings }, voices] = await Promise.all([loadVoiceSettings(), deviceVoices()]);
  const voice = pickVoice(voices, language, language === "es" ? settings.esVoice : settings.enVoice);
  const parts = pieces(text, language);
  if (!parts.length) return;
  tell(id);
  parts.forEach((part, index) => {
    const utterance = new SpeechSynthesisUtterance(part);
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? (language === "es" ? "es-US" : "en-US");
    utterance.rate = Math.min(1.3, Math.max(0.7, settings.speed / 100));
    if (index === parts.length - 1) {
      utterance.onend = () => speakingId === id && tell("");
      utterance.onerror = () => speakingId === id && tell("");
    }
    window.speechSynthesis.speak(utterance);
  });
}

/** For "Read replies aloud": true when this person turned it on. */
export async function readAloudOn(): Promise<boolean> {
  return (await loadVoiceSettings()).readAloud;
}

/** Drive mode: speaks, and resolves once the voice has finished (or could not speak). */
export async function speakAndWait(text: string, language: Language, id = "drive"): Promise<void> {
  await speak(text, language, id);
  if (nowSpeaking() !== id) return;
  // A safety limit: some browsers forget to say they finished.
  const limit = Date.now() + 8000 + text.length * 90;
  await new Promise<void>((resolve) => {
    const check = () => {
      if (nowSpeaking() !== id || Date.now() > limit) {
        unsubscribe();
        clearInterval(timer);
        if (nowSpeaking() === id) tell("");
        resolve();
      }
    };
    const unsubscribe = onSpeakingChange(check);
    const timer = setInterval(check, 500);
  });
}
