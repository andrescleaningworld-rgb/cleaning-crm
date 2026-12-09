"use client";

// "Ask Muse" chat (the floating Muse panel, ./MuseFloat.tsx). Ask how to do
// something on the page you're on, or about our data. Server:
// app/api/ask-muse (read only; answers how-to questions from Help only).
//
// Muse never does anything by itself. An action comes as a card:
//   - Open a page   -> goes there
//   - Save          -> "Do you want me to save this?" with the CRM's own
//                      read-back (what is saved, who gets a text). Yes saves it
//                      (app/api/ask-muse/act, the same assistant actions as
//                      voice, as you), No drops it; then Undo when it can be.
//   - Stop          -> why Muse can't do it (which account? turned off? not possible here)
// On iPhone, the keyboard's 🎤 dictation works in the box.
// The chat stays while the tab is open (sessionStorage), never saved anywhere else.

import { Fragment, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { BigButton, Sheet } from "@/app/ui";
import type { PickedAccount } from "./AccountPickerField";
import SpeakButton from "./speak-button";
import { looksSpanish, readAloudOn, speak, stopSpeaking, unlockSpeech } from "./muse-voice";

type Proposal =
  | { type: "open"; href: string; label: string }
  | { type: "save"; say: string; actionId: string; expiresAt: string }
  | { type: "stop"; say: string };

/** Cards from before Dec 9 2026 (kept in this tab's chat) had other types: shown as text only. */
const KNOWN = new Set(["open", "save", "stop"]);

type Message =
  | { who: "me"; text: string }
  | {
      who: "muse";
      text: string;
      help: { id: string; title: string }[];
      action: Proposal | null;
      actionState?: "yes" | "no" | "busy" | "failed" | "undone";
      note?: string;
      /** Saved, and that action can be undone. */
      canUndo?: boolean;
      /** For the 🔊 voice: the reply's language and its own id. */
      language?: "en" | "es";
      sid?: string;
    };

const KEY = "cwAskMuse";
const MAX_KEPT = 30;

/** "**Board**" in bold; line breaks kept. Plain text otherwise (never HTML). */
function Words({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, i) => (
        <Fragment key={i}>
          {i > 0 ? <br /> : null}
          {line.split("**").map((part, j) => (j % 2 ? <strong key={j}>{part}</strong> : <Fragment key={j}>{part}</Fragment>))}
        </Fragment>
      ))}
    </>
  );
}

function readKept(): Message[] {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEY) ?? "[]") as Message[];
    return Array.isArray(kept) ? kept.slice(-MAX_KEPT) : [];
  } catch {
    return [];
  }
}

export default function AskMuseSheet({ open, onClose, account }: { open: boolean; onClose: () => void; account: PickedAccount | null }) {
  const pathname = usePathname() || "/";
  const router = useRouter();
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement | null>(null);

  useEffect(() => setMessages(readKept()), []);
  // Closing the panel stops Muse's voice.
  useEffect(() => {
    if (!open) stopSpeaking();
  }, [open]);
  useEffect(() => {
    try {
      window.sessionStorage.setItem(KEY, JSON.stringify(messages.slice(-MAX_KEPT)));
    } catch {
      // private mode: the chat just isn't kept
    }
    end.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  const update = (index: number, change: Partial<Extract<Message, { who: "muse" }>>) =>
    setMessages((current) => current.map((message, i) => (i === index && message.who === "muse" ? { ...message, ...change } : message)));

  async function ask() {
    const text = question.trim();
    if (!text || busy) return;
    // iPhone: speech starts only from a tap, so "Read replies aloud" can speak the answer when it comes.
    unlockSpeech();
    setError("");
    setBusy(true);
    const history = messages.slice(-6).map((m) => ({ who: m.who, text: m.text }));
    setMessages((current) => [...current, { who: "me", text }]);
    setQuestion("");
    try {
      const response = await fetch("/api/ask-muse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: text, pathname, accountId: account?.id ?? "", history }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        reply?: string;
        help?: { id: string; title: string }[];
        action?: Proposal | null;
        language?: "en" | "es";
      };
      if (!data.success || !data.reply) throw new Error(data.error || "Muse did not answer. Try again in a minute.");
      const reply = data.reply;
      const language = data.language === "es" ? "es" : "en";
      const sid = `ask-${Date.now()}`;
      const action = data.action && KNOWN.has(data.action.type) ? data.action : null;
      setMessages((current) => [...current, { who: "muse", text: reply, help: data.help ?? [], action, language, sid }]);
      // Read aloud: the reply, then the card's read-back and the question, so it can be confirmed by ear.
      const card = action?.type === "save" ? ` ${action.say} ${language === "es" ? "¿Quieres que lo guarde?" : "Do you want me to save this?"}` : action?.type === "stop" ? ` ${action.say}` : "";
      if (await readAloudOn()) void speak(`${reply}${card}`, language, sid);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Muse did not answer. Check the signal and try again.");
      setQuestion(text);
      setMessages((current) => current.slice(0, -1));
    } finally {
      setBusy(false);
    }
  }

  /** A button on a save card: Yes (confirm), No (cancel) or Undo. Every answer is shown as it comes. */
  async function act(index: number, action: Proposal, op: "confirm" | "cancel" | "undo", language: "en" | "es") {
    if (action.type === "open") {
      update(index, { actionState: "yes" });
      onClose();
      router.push(action.href);
      return;
    }
    if (action.type !== "save") return;
    update(index, { actionState: "busy" });
    try {
      const response = await fetch("/api/ask-muse/act", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op, actionId: action.actionId, language }),
      });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; say?: string; canUndo?: boolean };
      const say = data.say || (data.success ? "Done." : "That didn't work, nothing was saved. Try again, or do it on the page.");
      if (op === "cancel") update(index, { actionState: "no", note: say });
      else if (op === "undo") update(index, data.success ? { actionState: "undone", note: say, canUndo: false } : { actionState: "yes", note: say, canUndo: false });
      else update(index, data.success ? { actionState: "yes", note: say, canUndo: data.canUndo === true } : { actionState: "failed", note: say });
      if (await readAloudOn()) void speak(say, language, `act-${Date.now()}`);
    } catch {
      update(index, { actionState: op === "confirm" ? "failed" : "yes", note: "No signal: I couldn't reach the CRM. Nothing changed. Try again." });
    }
  }

  return (
    <>
      <Sheet
        open={open}
        title="Ask Muse"
        text={account ? `How to do things here, or about our data. Account: ${account.name}.` : "How to do things here, or about our data."}
        onClose={onClose}
      >
        <div className="ask-muse">
          {messages.length === 0 ? (
            <p className="ui-muted">
              Try: &ldquo;How do I add an extra job?&rdquo; · &ldquo;Which of my accounts weren&apos;t visited in 30 days?&rdquo; · &ldquo;Add a complaint here: trash not taken out.&rdquo;
            </p>
          ) : null}
          <div className="ask-muse-log" aria-live="polite">
            {messages.map((message, index) =>
              message.who === "me" ? (
                <p key={index} className="ask-muse-me">
                  {message.text}
                </p>
              ) : (
                <div key={index} className="ask-muse-reply">
                  <p>
                    <Words text={message.text} />
                  </p>
                  <SpeakButton id={message.sid ?? `ask-old-${index}`} text={message.text} language={message.language ?? (looksSpanish(message.text) ? "es" : "en")} />
                  {message.help.length ? (
                    <p className="ask-muse-help">
                      From Help:{" "}
                      {message.help.map((h, i) => (
                        <Fragment key={h.id}>
                          {i > 0 ? " · " : ""}
                          <a href={`/help#help-${h.id}`}>{h.title}</a>
                        </Fragment>
                      ))}
                    </p>
                  ) : null}
                  {message.action && KNOWN.has(message.action.type) ? (
                    <div className="ask-muse-card" role="group" aria-label="Muse suggests">
                      {message.action.type === "open" ? <p className="ui-strong">{message.action.label}</p> : null}
                      {message.action.type === "save" ? (
                        <>
                          <p className="ui-strong">Do you want me to save this?</p>
                          <p className="ask-muse-quote">{message.action.say}</p>
                        </>
                      ) : null}
                      {message.action.type === "stop" ? <p role="status">{message.action.say}</p> : null}
                      {message.note ? <p role={message.actionState === "failed" ? "alert" : "status"} className={message.actionState === "yes" || message.actionState === "undone" ? "ui-strong" : undefined}>{message.note}</p> : null}
                      {message.action.type !== "stop" && (!message.actionState || message.actionState === "failed" || message.actionState === "busy") ? (
                        <div className="ui-actions-row">
                          <BigButton
                            busy={message.actionState === "busy"}
                            busyLabel="Saving…"
                            disabled={message.actionState === "busy"}
                            onClick={() => void act(index, message.action!, "confirm", message.language ?? "en")}
                          >
                            {message.action.type === "save" ? "Yes, save it" : "Yes"}
                          </BigButton>
                          <BigButton kind="second" disabled={message.actionState === "busy"} onClick={() => (message.action!.type === "save" ? void act(index, message.action!, "cancel", message.language ?? "en") : update(index, { actionState: "no", note: "Not done." }))}>
                            No
                          </BigButton>
                        </div>
                      ) : null}
                      {message.action.type === "save" && message.actionState === "yes" && message.canUndo ? (
                        <BigButton kind="quiet" onClick={() => void act(index, message.action!, "undo", message.language ?? "en")}>
                          Undo
                        </BigButton>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )
            )}
            {busy ? (
              <p role="status" className="ui-muted">
                Muse is thinking…
              </p>
            ) : null}
            <div ref={end} />
          </div>

          {error ? <p role="alert">{error}</p> : null}
          <label className="ui-field">
            <span className="ui-label">Your question</span>
            <textarea
              className="ui-input ask-muse-box"
              rows={3}
              maxLength={800}
              value={question}
              disabled={busy}
              placeholder="Type, or tap the 🎤 on your keyboard"
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void ask();
                }
              }}
            />
          </label>
          <BigButton busy={busy} busyLabel="Asking…" disabled={!question.trim()} onClick={() => void ask()}>
            Ask
          </BigButton>
          {messages.length ? (
            <BigButton kind="quiet" disabled={busy} onClick={() => setMessages([])}>
              Clear the chat
            </BigButton>
          ) : null}
          <p className="ui-muted">Muse is AI: check before acting. It answers how-to questions only from Help, and saves nothing until you tap Yes. Everything it saves is in the Activity Log.</p>
        </div>
      </Sheet>

    </>
  );
}
