"use client";

// Drive mode: hands-free Muse for driving. Staff only (proxy.ts default gate;
// /api/assistant/drive checks the login too). One huge mic button:
//   tap → it listens → Meta turns the words into text (/api/recordings/transcribe,
//   the Recorder's) → /api/assistant/drive answers (lib/assistant/drive.ts) →
//   Muse says it in her voice (app/components/muse-voice.ts) → it listens again.
// Tap again, or say "stop" / "para", to end. A read-back waits for "yes / sí /
// dale / hazlo"; anything else drops it. The screen stays awake while it's on.
//
// iPhone and Android: the page must stay on screen. The phone stops a web
// page's microphone when the screen locks or another app (Maps, Waze) is opened.

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { keepScreenOn } from "@/app/components/recorder/audio";
import { speakAndWait, stopSpeaking, unlockSpeech } from "@/app/components/muse-voice";
import type { Language } from "@/lib/assistant/speak";
import { openEars, type Ears } from "./listen";

type Mode = "off" | "starting" | "listening" | "thinking" | "speaking" | "confirm";
type Turn = { heard: string; said: string };

const STOP = /^(stop|stop drive|stop drive mode|that's all|thats all|bye|goodbye|para|parar|alto|detente|eso es todo|adios|adiós)[.!]*$/i;

const LABEL: Record<Mode, { en: string; es: string }> = {
  off: { en: "Tap to start", es: "Toca para empezar" },
  starting: { en: "Starting…", es: "Empezando…" },
  listening: { en: "Listening…", es: "Escuchando…" },
  thinking: { en: "Thinking…", es: "Pensando…" },
  speaking: { en: "Muse is talking", es: "Muse está hablando" },
  confirm: { en: "Say yes or no", es: "Di sí o no" },
};

const SAY = {
  hello: { en: "Drive mode is on. Ask me anything.", es: "Modo de manejo encendido. Pregúntame lo que quieras." },
  noSignal: { en: "No signal. Try again.", es: "No hay señal. Inténtalo otra vez." },
  unclear: { en: "Sorry, I didn't catch that.", es: "Perdón, no te entendí." },
  bye: { en: "Drive mode off.", es: "Modo de manejo apagado." },
};

export default function DrivePage() {
  const [mode, setMode] = useState<Mode>("off");
  const [heard, setHeard] = useState("");
  const [reply, setReply] = useState("");
  const [note, setNote] = useState("");
  const [language, setLanguage] = useState<Language>("en");
  const active = useRef(false);
  const ears = useRef<Ears | null>(null);
  const release = useRef<(() => void) | null>(null);
  const pending = useRef("");
  const history = useRef<Turn[]>([]);
  const lang = useRef<Language>("en");
  const ring = useRef<HTMLButtonElement | null>(null);

  const end = useCallback(async (why = "") => {
    active.current = false;
    pending.current = "";
    stopSpeaking();
    ears.current?.cancel();
    await ears.current?.close();
    ears.current = null;
    release.current?.();
    release.current = null;
    setMode("off");
    if (why) setNote(why);
  }, []);

  useEffect(() => () => void end(), [end]);

  // The ring around the mic grows with the sound while listening.
  useEffect(() => {
    if (mode !== "listening") return;
    let frame = 0;
    const draw = () => {
      ring.current?.style.setProperty("--level", String(ears.current?.level() ?? 0));
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [mode]);

  async function say(text: string, as: Language, confirming = false) {
    setReply(text);
    setMode(confirming ? "confirm" : "speaking");
    await speakAndWait(text, as, "drive");
  }

  async function loop() {
    while (active.current && ears.current) {
      setMode(pending.current ? "confirm" : "listening");
      const wav = await ears.current.listen();
      if (!active.current) break;
      if (!wav) continue;
      setMode("thinking");

      let text = "";
      try {
        const response = await fetch("/api/recordings/transcribe", { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav.slice().buffer as ArrayBuffer });
        const data = (await response.json().catch(() => ({}))) as { text?: string; error?: string };
        if (!response.ok) throw new Error(data.error || "transcribe");
        text = String(data.text ?? "").trim();
      } catch {
        if (active.current) await say(SAY.noSignal[lang.current], lang.current);
        continue;
      }
      if (!active.current) break;
      if (!text) continue;
      setHeard(text);
      if (STOP.test(text.trim())) {
        const as = /^(para|parar|alto|detente|eso es todo|adios|adiós)/i.test(text.trim()) ? "es" : lang.current;
        await say(SAY.bye[as], as);
        await end();
        return;
      }

      try {
        const response = await fetch("/api/assistant/drive", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, pendingId: pending.current, history: history.current.slice(-3), language: lang.current }),
        });
        const data = (await response.json().catch(() => ({}))) as { say?: string; language?: Language; pendingId?: string };
        const as: Language = data.language === "es" ? "es" : "en";
        lang.current = as;
        setLanguage(as);
        pending.current = data.pendingId ?? "";
        const answer = data.say || SAY.unclear[as];
        history.current = [...history.current, { heard: text, said: answer }].slice(-3);
        if (!active.current) break;
        await say(answer, as, Boolean(pending.current));
      } catch {
        if (active.current) await say(SAY.noSignal[lang.current], lang.current);
      }
    }
  }

  async function start() {
    setNote("");
    setHeard("");
    setReply("");
    // iPhone: sound and the microphone start only from this tap.
    unlockSpeech();
    setMode("starting");
    try {
      ears.current = await openEars((why) => void end(why));
    } catch (error) {
      setMode("off");
      setNote(error instanceof Error && /denied|allowed|permission/i.test(error.message) ? "Allow the microphone for this app, then tap again." : "The microphone did not start. Tap to try again.");
      return;
    }
    release.current = await keepScreenOn();
    if (!("wakeLock" in navigator)) setNote("This phone may let the screen sleep. Keep it on in Settings → Display.");
    active.current = true;
    history.current = [];
    pending.current = "";
    await say(SAY.hello[lang.current], lang.current);
    void loop();
  }

  const on = mode !== "off";
  const label = LABEL[mode][language];

  return (
    <div className="drive" data-mode={mode}>
      <div className="drive-top">
        <Link href="/" className="drive-exit" onClick={() => void end()}>
          ← Exit
        </Link>
        <span className="drive-title">Drive mode</span>
      </div>

      <button
        ref={ring}
        type="button"
        className="drive-mic"
        aria-pressed={on}
        aria-label={on ? "Stop Drive mode" : "Start Drive mode"}
        onClick={() => (on ? void end() : void start())}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="2" width="6" height="12" rx="3" />
          <path d="M5 10a7 7 0 0 0 14 0" />
          <path d="M12 17v5" />
        </svg>
        <span className="drive-label">{label}</span>
      </button>

      <div className="drive-words" aria-live="polite">
        {heard ? (
          <p className="drive-heard">
            <span>{language === "es" ? "Tú" : "You"}</span> {heard}
          </p>
        ) : null}
        {reply ? (
          <p className="drive-reply">
            <span>Muse</span> {reply}
          </p>
        ) : null}
        {!heard && !reply && !note ? (
          <p className="drive-hint">
            {on ? "Ask: “How many open complaints?” or say: “Pin a note for me: call the bank.”" : "Tap the mic, then talk. Say “stop” to end. Keep this screen open while you drive."}
          </p>
        ) : null}
        {note ? <p className="drive-note">{note}</p> : null}
      </div>
    </div>
  );
}
