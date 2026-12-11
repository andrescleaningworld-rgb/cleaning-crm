"use client";

// Ava (called "the Personal Assistant" until Dec 11 2026): the logged-in person's
// own hands-free CRM agent, made with Claude (lib/claude/agent.ts). Staff only
// (proxy.ts default gate; /api/claude checks the login too).
//
//   One giant mic: tap → it listens → Meta turns the words into text
//   (/api/recordings/transcribe, the Recorder's and Drive mode's) → Claude works
//   it out (/api/claude) → it answers out loud in the female voice
//   (app/components/muse-voice.ts) → it listens again by itself. Say "stop",
//   "goodbye" or "thanks Ava" / "gracias Ava" (or tap the mic) to end; 20
//   seconds with nobody talking ends it too. Mute = it stops talking, still listens.
//
//   From a push (/claude?push=<id>, lib/ava/pushes.ts): Ava opens with the
//   push's words and suggested replies to tap (they are sent like spoken words;
//   "Not now" just closes it). Nothing is done without a yes.
//   Typing and the starter questions work too (answers are then shown, not spoken,
//   unless the mic is on).
//
//   Opening: a one-sentence heads-up for this person by first name (stuck
//   papers in their square, new complaints on their accounts, to-dos due today:
//   /api/claude/checkin), shown at once and said out loud when the mic starts,
//   before it listens.
//
//   Trusted kinds (owner's "Do and tell", lib/ava/trust.ts): done at once and
//   shown as done, each with Undo.
//
//   Changes: Claude prepares them and says in one sentence what it will do. One
//   spoken "yes" (or the Yes button) does them all (/api/claude/act); anything
//   else drops them. "Undo that" asks first, then puts back your last change.
//
// The phone must keep this page on screen (the microphone stops when it locks).

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { keepScreenOn } from "@/app/components/recorder/audio";
import { speakAndWait, stopSpeaking, unlockSpeech } from "@/app/components/muse-voice";
import { openEars, type Ears } from "@/app/drive/listen";
import type { Language } from "@/lib/assistant/speak";

type Mode = "off" | "starting" | "listening" | "thinking" | "speaking" | "confirm";
type Card = { title: string; detail: string; href: string };
type Prepared = { actionId: string; name: string; say: string; expiresAt: string };
type Done = { actionId: string; ok: boolean; say: string; canUndo: boolean };
type Turn = { id: number; who: "you" | "claude"; text: string; cards?: Card[]; pending?: Prepared[]; state?: "waiting" | "done" | "dropped"; done?: Done[]; replies?: string[]; autoDone?: Done[] };
type HistoryTurn = { role: "user" | "assistant"; text: string };

const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const STOP = /^(stop|stop listening|that's all|thats all|bye|goodbye|good bye|bye bye|para|parar|alto|detente|eso es todo|adios|chao|(ok |okay )?(thanks|thank you|thank you so much|thanks a lot) ava|(ok |okay )?(gracias|muchas gracias) ava|(that's all|thats all),? thanks( ava)?|eso es todo,? gracias( ava)?)$/;
const SPANISH_STOP = /^(para|parar|alto|detente|eso es todo|adios|chao|gracias|muchas gracias|ok gracias)/;
/** Nobody talked for this long (the ears give up after 20 s): the conversation ends. */
const QUIET_END_MS = 19_000;
const NOT_NOW = /^(not now|ahora no)$/i;
const YES = /^(yes|yeah|yep|yup|yes please|do it|go ahead|confirm|ok do it|okay do it|sure|si|si por favor|dale|hazlo|claro|adelante)( (please|do it|hazlo|dale|go ahead|por favor))*$/;
const NO_ONLY = /^(no|nope|no thanks|cancel|cancel it|don't|do not|never mind|nevermind|no gracias|cancela|cancelalo|olvidalo)( (no|please|por favor|thanks|gracias))*$/;
const UNDO = /^(please )?(undo( that| it| the last one| my last change)?|deshaz( eso| lo)?|deshazlo|deshacer( eso)?|anula( eso)?|anulalo)( please| por favor)?$/;

const STARTERS = ["Greg's stops today", "What's on my board?", "Open complaints", "Accounts not visited in 30+ days", "Extra jobs this week", "Supply orders waiting"];

const LABEL: Record<Mode, { en: string; es: string }> = {
  off: { en: "Tap to talk", es: "Toca para hablar" },
  starting: { en: "Starting…", es: "Empezando…" },
  listening: { en: "Listening…", es: "Escuchando…" },
  thinking: { en: "Working on it…", es: "Trabajando…" },
  speaking: { en: "Talking…", es: "Hablando…" },
  confirm: { en: "Say yes or no", es: "Di sí o no" },
};

const SAY = {
  hello: { en: "I'm listening.", es: "Te escucho." },
  noSignal: { en: "No signal. Try again.", es: "No hay señal. Inténtalo otra vez." },
  bye: { en: "Goodbye.", es: "Adiós." },
  dropped: { en: "Okay, I didn't do it.", es: "Listo, no lo hice." },
  quietEnd: { en: "I'll stop listening now. Tap the mic when you need me.", es: "Dejo de escuchar. Toca el micrófono cuando me necesites." },
  quietNote: { en: "Ended after 20 seconds of quiet.", es: "Terminó tras 20 segundos sin hablar." },
  undoAsk: { en: "Undo your last change? Say yes.", es: "¿Deshago tu último cambio? Di sí." },
  okay: { en: "Okay.", es: "Listo." },
};

const MUTE_KEY = "cwClaudeMuted";

export default function PersonalAssistantPage() {
  const [mode, setMode] = useState<Mode>("off");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [typed, setTyped] = useState("");
  const [note, setNote] = useState("");
  const [muted, setMuted] = useState(false);
  const [language, setLanguage] = useState<Language>("en");
  const [engine, setEngine] = useState<"claude" | "muse" | "">("");
  const [busy, setBusy] = useState(false);
  const headsUp = useRef<{ say: string; at: number } | null>(null);

  const active = useRef(false);
  const ears = useRef<Ears | null>(null);
  const release = useRef<(() => void) | null>(null);
  const working = useRef(false);
  const pending = useRef<{ turnId: number; ids: string[] } | null>(null);
  const undoAsked = useRef(false);
  const history = useRef<HistoryTurn[]>([]);
  /** Only what the person said in this conversation, sent when it ends (/api/claude/end: note suggestions for the owner to review). */
  const said = useRef<string[]>([]);
  /** When this conversation started (for its summary: the changes made since then). */
  const startedAt = useRef<number | null>(null);
  const lang = useRef<Language>("en");
  const mutedRef = useRef(false);
  const nextId = useRef(1);
  const ring = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/claude", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { engine?: string }) => alive && setEngine(data.engine === "muse" ? "muse" : "claude"))
      .catch(() => alive && setEngine("claude"));
    // Opened from one of Ava's pushes: she starts with its words and suggested replies.
    // Otherwise the heads-up, shown at once (said when the mic starts).
    const pushId = new URLSearchParams(window.location.search).get("push");
    void (pushId ? fetchPush(pushId) : Promise.resolve(false)).then(async (opened) => {
      if (opened || !alive) return;
      const text = await fetchHeadsUp();
      if (alive && text) {
        addTurn({ who: "claude", text });
        remember("assistant", text);
      }
    });
    try {
      const saved = window.localStorage.getItem(MUTE_KEY) === "1";
      mutedRef.current = saved;
      setMuted(saved);
    } catch {
      /* private mode: not muted */
    }
    return () => {
      alive = false;
    };
    // Once, when the page opens (the push or the heads-up).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** One of their own pushes: shown as Ava's opening, with the replies to tap. False when it is gone. */
  async function fetchPush(id: string): Promise<boolean> {
    try {
      const response = await fetch(`/api/ava/push?id=${encodeURIComponent(id)}`, { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; push?: { title: string; body: string; replies: { en: string[]; es: string[] } } };
      if (!data.success || !data.push) return false;
      const text = `${data.push.title}. ${data.push.body}`;
      headsUp.current = { say: text, at: Date.now() };
      addTurn({ who: "claude", text, replies: data.push.replies[lang.current] ?? data.push.replies.en });
      remember("assistant", text);
      return true;
    } catch {
      return false;
    }
  }

  /** A suggested reply under a push: sent like spoken words; "Not now" just closes it. */
  function reply(turnId: number, text: string) {
    changeTurn(turnId, { replies: [] });
    if (NOT_NOW.test(text.trim())) {
      addTurn({ who: "you", text });
      addTurn({ who: "claude", text: SAY.okay[lang.current] });
      return;
    }
    send(text);
  }

  /** This person's heads-up sentence ("" when it could not be read). */
  async function fetchHeadsUp(): Promise<string> {
    try {
      const response = await fetch(`/api/claude/checkin?language=${lang.current}`, { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as { say?: string };
      const text = String(data.say ?? "").trim();
      if (text) headsUp.current = { say: text, at: Date.now() };
      return text;
    } catch {
      return "";
    }
  }

  /** The conversation is over (Exit, "stop", leaving the page): hand over what the person said, once. */
  const flushSaid = useCallback(() => {
    const words = said.current.filter((text) => text && !/^(yes|yeah|yep|sí|si|no|ok|okay)\.?$/i.test(text.trim()));
    said.current = [];
    const began = startedAt.current;
    startedAt.current = null;
    // One real thing said is enough for the summary (note suggestions need two: the server checks).
    if (words.length < 1) return;
    const body = JSON.stringify({ said: words.slice(-20), startedAt: began });
    try {
      if (!navigator.sendBeacon?.("/api/claude/end", new Blob([body], { type: "application/json" }))) {
        void fetch("/api/claude/end", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => undefined);
      }
    } catch {
      /* best effort: a lost suggestion is no harm */
    }
  }, []);

  useEffect(() => {
    window.addEventListener("pagehide", flushSaid);
    return () => {
      window.removeEventListener("pagehide", flushSaid);
      flushSaid();
    };
  }, [flushSaid]);

  const end = useCallback(async (why = "") => {
    active.current = false;
    stopSpeaking();
    ears.current?.cancel();
    await ears.current?.close();
    ears.current = null;
    release.current?.();
    release.current = null;
    setMode("off");
    if (why) {
      setNote(why);
      // "Stop" / "goodbye": this conversation is over.
      flushSaid();
    }
  }, [flushSaid]);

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

  const addTurn = (turn: Omit<Turn, "id">): number => {
    const id = nextId.current++;
    setTurns((now) => [{ ...turn, id }, ...now].slice(0, 30));
    return id;
  };
  const changeTurn = (id: number, change: Partial<Turn>) => setTurns((now) => now.map((turn) => (turn.id === id ? { ...turn, ...change } : turn)));
  const remember = (role: HistoryTurn["role"], text: string) => {
    history.current = [...history.current, { role, text }].slice(-8);
    if (role === "user") {
      said.current = [...said.current, text].slice(-20);
      startedAt.current ??= Date.now() - 60_000;
    }
  };

  /** Says it out loud when the mic is on and not muted; always shown. */
  async function say(text: string, confirming = false) {
    setMode(active.current ? (confirming ? "confirm" : "speaking") : "off");
    if (active.current && !mutedRef.current) await speakAndWait(text, lang.current, "claude");
    if (active.current) setMode(confirming ? "confirm" : "listening");
  }

  async function act(body: Record<string, unknown>): Promise<{ success?: boolean; say?: string; done?: Done[] }> {
    const response = await fetch("/api/claude/act", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, language: lang.current }) });
    return (await response.json().catch(() => ({ say: SAY.noSignal[lang.current] }))) as { success?: boolean; say?: string; done?: Done[] };
  }

  async function confirmPending() {
    const waiting = pending.current;
    if (!waiting) return;
    pending.current = null;
    setMode("thinking");
    const result = await act({ op: "confirm", actionIds: waiting.ids }).catch(() => ({ say: SAY.noSignal[lang.current], done: [] as Done[] }));
    changeTurn(waiting.turnId, { state: "done", done: result.done ?? [] });
    const text = result.say || SAY.noSignal[lang.current];
    remember("user", "yes");
    remember("assistant", text);
    addTurn({ who: "claude", text });
    await say(text);
  }

  async function dropPending(quiet: boolean) {
    const waiting = pending.current;
    if (!waiting) return;
    pending.current = null;
    changeTurn(waiting.turnId, { state: "dropped" });
    await act({ op: "cancel", actionIds: waiting.ids }).catch(() => null);
    if (!quiet) {
      remember("assistant", SAY.dropped[lang.current]);
      addTurn({ who: "claude", text: SAY.dropped[lang.current] });
      await say(SAY.dropped[lang.current]);
    }
  }

  async function undoLast(actionId?: string) {
    setMode("thinking");
    const result = await act({ op: "undo", actionId: actionId ?? "" }).catch(() => ({ say: SAY.noSignal[lang.current] }));
    const text = result.say || SAY.noSignal[lang.current];
    addTurn({ who: "claude", text });
    remember("assistant", text);
    await say(text);
  }

  /** One thing said or typed. */
  async function handle(raw: string) {
    const text = raw.trim();
    if (!text || working.current) return;
    working.current = true;
    setBusy(true);
    setNote("");
    addTurn({ who: "you", text });
    const words = plain(text);
    try {
      if (pending.current) {
        if (YES.test(words)) return await confirmPending();
        if (NO_ONLY.test(words)) return await dropPending(false);
        // Anything else: the read-back is dropped, and this is a new request (a change to it makes it again).
        await dropPending(true);
      }
      if (undoAsked.current) {
        undoAsked.current = false;
        if (YES.test(words)) return await undoLast();
        if (NO_ONLY.test(words)) {
          addTurn({ who: "claude", text: SAY.okay[lang.current] });
          return await say(SAY.okay[lang.current]);
        }
      }
      if (UNDO.test(words)) {
        undoAsked.current = true;
        addTurn({ who: "claude", text: SAY.undoAsk[lang.current] });
        return await say(SAY.undoAsk[lang.current], true);
      }

      setMode("thinking");
      const response = await fetch("/api/claude", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, history: history.current, language: lang.current }),
      });
      const data = (await response.json().catch(() => ({}))) as { say?: string; language?: Language; pending?: Prepared[]; cards?: Card[]; engine?: string; done?: Done[] };
      if (data.engine === "muse") setEngine("muse");
      const as: Language = data.language === "es" ? "es" : "en";
      lang.current = as;
      setLanguage(as);
      const answer = data.say || SAY.noSignal[as];
      const prepared = Array.isArray(data.pending) ? data.pending : [];
      const autoDone = Array.isArray(data.done) ? data.done : [];
      const turnId = addTurn({ who: "claude", text: answer, cards: data.cards ?? [], pending: prepared, state: prepared.length ? "waiting" : undefined, autoDone });
      remember("user", text);
      const doneNote = autoDone.length ? `\n(Already done: ${autoDone.map((d) => d.say).join(" ")})` : "";
      remember("assistant", prepared.length ? `${answer}${doneNote}\n(Prepared, waiting for yes: ${prepared.map((p) => p.say).join(" ")})` : `${answer}${doneNote}`);
      pending.current = prepared.length ? { turnId, ids: prepared.map((p) => p.actionId) } : null;
      await say(answer, prepared.length > 0);
    } catch {
      addTurn({ who: "claude", text: SAY.noSignal[lang.current] });
      await say(SAY.noSignal[lang.current]);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function loop() {
    while (active.current && ears.current) {
      // Never listen while a typed question or a tap is being worked on (it would hear the answer).
      while (working.current && active.current) await new Promise((resolve) => setTimeout(resolve, 150));
      if (!active.current || !ears.current) break;
      setMode(pending.current || undoAsked.current ? "confirm" : "listening");
      const began = Date.now();
      const wav = await ears.current.listen();
      if (!active.current) break;
      // Nobody said anything for 20 seconds (not a tap or a typed question cutting in): the conversation ends.
      if (!wav && !working.current && Date.now() - began >= QUIET_END_MS) {
        if (pending.current) await dropPending(true);
        undoAsked.current = false;
        if (!mutedRef.current) await speakAndWait(SAY.quietEnd[lang.current], lang.current, "claude");
        flushSaid();
        await end();
        setNote(SAY.quietNote[lang.current]);
        return;
      }
      if (!wav || working.current) continue;
      setMode("thinking");
      let text = "";
      try {
        const response = await fetch("/api/recordings/transcribe", { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav.slice().buffer as ArrayBuffer });
        const data = (await response.json().catch(() => ({}))) as { text?: string; error?: string };
        if (!response.ok) throw new Error(data.error || "transcribe");
        text = String(data.text ?? "").trim();
      } catch {
        if (active.current) await say(SAY.noSignal[lang.current]);
        continue;
      }
      if (!active.current) break;
      if (!text) continue;
      if (STOP.test(plain(text))) {
        const as: Language = SPANISH_STOP.test(plain(text)) ? "es" : lang.current;
        if (pending.current) await dropPending(true);
        addTurn({ who: "you", text });
        if (!mutedRef.current) await speakAndWait(SAY.bye[as], as, "claude");
        flushSaid();
        await end();
        return;
      }
      await handle(text);
    }
  }

  async function start() {
    setNote("");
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
    // The heads-up before listening: the one already shown when it is fresh, else a new one.
    const fresh = headsUp.current && Date.now() - headsUp.current.at < 120_000 && turns.length <= 1 ? headsUp.current.say : "";
    let opening = fresh;
    if (!opening) {
      opening = await fetchHeadsUp();
      if (opening) {
        addTurn({ who: "claude", text: opening });
        remember("assistant", opening);
      }
    }
    await say(opening ? `${opening} ${SAY.hello[lang.current]}` : SAY.hello[lang.current]);
    void loop();
  }

  function toggleMute() {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    if (next) stopSpeaking();
    try {
      window.localStorage.setItem(MUTE_KEY, next ? "1" : "0");
    } catch {
      /* not kept */
    }
  }

  /** A tap (Yes, No, Undo): the mic stops listening first, so it never hears the answer. */
  function tap(job: () => Promise<void>) {
    if (working.current) return;
    ears.current?.cancel();
    working.current = true;
    setBusy(true);
    void job().finally(() => {
      working.current = false;
      setBusy(false);
    });
  }

  function send(text: string) {
    setTyped("");
    ears.current?.cancel();
    void handle(text);
  }

  const on = mode !== "off";

  if (engine === "muse") {
    return (
      <div className="drive claude">
        <div className="drive-top">
          <Link href="/" className="drive-exit">
            ← Exit
          </Link>
          <span className="drive-title">Ava</span>
        </div>
        <p className="drive-note">Ava is turned off: the owner switched back to Muse (Settings → Assistants).</p>
        <Link href="/drive" className="claude-chip">
          Open Muse Drive mode
        </Link>
      </div>
    );
  }

  return (
    <div className="drive claude" data-mode={mode}>
      <div className="drive-top">
        <Link
          href="/"
          className="drive-exit"
          onClick={() => {
            flushSaid();
            void end();
          }}
        >
          ← Exit
        </Link>
        <span className="drive-title">Ava</span>
        <button type="button" className="claude-mute" aria-pressed={muted} onClick={toggleMute}>
          {muted ? "🔇 Muted" : "🔊 Voice on"}
        </button>
      </div>

      <button
        ref={ring}
        type="button"
        className="drive-mic"
        aria-pressed={on}
        aria-label={on ? "Stop listening" : "Start talking to Ava"}
        onClick={() => (on ? void end() : void start())}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="2" width="6" height="12" rx="3" />
          <path d="M5 10a7 7 0 0 0 14 0" />
          <path d="M12 17v5" />
        </svg>
        <span className="drive-label">{busy && !on ? LABEL.thinking[language] : LABEL[mode][language]}</span>
      </button>

      {note ? <p className="drive-note">{note}</p> : null}

      <form
        className="claude-type"
        onSubmit={(event) => {
          event.preventDefault();
          send(typed);
        }}
      >
        <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={language === "es" ? "O escribe aquí…" : "Or type here…"} aria-label="Type a question or a request" enterKeyHint="send" />
        <button type="submit" disabled={!typed.trim() || busy}>
          {language === "es" ? "Enviar" : "Send"}
        </button>
      </form>

      {turns.length === 0 ? (
        <div className="claude-starters" aria-label="Starter questions">
          {STARTERS.map((question) => (
            <button key={question} type="button" className="claude-chip" disabled={busy} onClick={() => send(question)}>
              {question}
            </button>
          ))}
        </div>
      ) : null}

      <div className="claude-turns" aria-live="polite">
        {turns.map((turn) => (
          <div key={turn.id} className={`claude-turn claude-${turn.who}`}>
            <span className="claude-who">{turn.who === "you" ? (language === "es" ? "Tú" : "You") : "Ava"}</span>
            <p>{turn.text}</p>

            {turn.replies && turn.replies.length ? (
              <div className="claude-starters" aria-label={language === "es" ? "Respuestas sugeridas" : "Suggested replies"}>
                {turn.replies.map((text) => (
                  <button key={text} type="button" className="claude-chip" disabled={busy} onClick={() => reply(turn.id, text)}>
                    {text}
                  </button>
                ))}
              </div>
            ) : null}

            {turn.pending && turn.pending.length ? (
              <div className={`claude-card claude-pending is-${turn.state}`}>
                <ul>
                  {turn.pending.map((item) => {
                    const done = turn.done?.find((d) => d.actionId === item.actionId);
                    return (
                      <li key={item.actionId}>
                        {item.say}
                        {done ? <strong className={done.ok ? "claude-ok" : "claude-bad"}> {done.say}</strong> : null}
                        {done?.canUndo ? (
                          <button type="button" className="claude-small" disabled={busy} onClick={() => tap(() => undoLast(item.actionId))}>
                            Undo
                          </button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                {turn.state === "waiting" ? (
                  <div className="claude-yesno">
                    <button type="button" className="claude-yes" disabled={busy} onClick={() => tap(confirmPending)}>
                      {language === "es" ? "Sí, hazlo" : "Yes, do it"}
                    </button>
                    <button type="button" className="claude-no" disabled={busy} onClick={() => tap(() => dropPending(false))}>
                      No
                    </button>
                  </div>
                ) : null}
                {turn.state === "dropped" ? <p className="claude-muted">{language === "es" ? "No se hizo." : "Not done."}</p> : null}
              </div>
            ) : null}

            {turn.autoDone && turn.autoDone.length ? (
              <div className="claude-card claude-pending is-done">
                <ul>
                  {turn.autoDone.map((item) => (
                    <li key={item.actionId}>
                      <strong className={item.ok ? "claude-ok" : "claude-bad"}>{item.ok ? "✓ " : ""}{item.say}</strong>
                      {item.canUndo ? (
                        <button type="button" className="claude-small" disabled={busy} onClick={() => tap(() => undoLast(item.actionId))}>
                          Undo
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {turn.cards && turn.cards.length ? (
              <div className="claude-cards">
                {turn.cards.map((card, index) =>
                  card.href ? (
                    <Link key={index} href={card.href} className="claude-card" onClick={() => void end()}>
                      <strong>{card.title}</strong>
                      {card.detail ? <span>{card.detail}</span> : null}
                    </Link>
                  ) : (
                    <div key={index} className="claude-card">
                      <strong>{card.title}</strong>
                      {card.detail ? <span>{card.detail}</span> : null}
                    </div>
                  )
                )}
              </div>
            ) : null}
          </div>
        ))}
      </div>

      {!on && turns.length === 0 ? <p className="drive-hint">Tap the mic and talk. It answers out loud and listens again. Say “stop”, “goodbye” or “thanks Ava” to end; it also stops after 20 seconds of quiet. Keep this screen open while you drive.</p> : null}
    </div>
  );
}
