"use client";

// "Ask Muse" chat (the floating Muse panel, ./MuseFloat.tsx). Ask how to do
// something on the page you're on, or about our data. Server:
// app/api/ask-muse (read only; answers how-to questions from Help only).
//
// Muse never does anything by itself. An action comes as a card with what
// will happen and Yes / No:
//   - Open a page          -> goes there
//   - Add a note           -> app/api/ask-muse/act (no email)
//   - Pin Board paper      -> the normal pin (app/api/board): texts that square's manager, the card says so
//   - CW Now to-do         -> opens the filled-in CW Now form; you send it there
// On iPhone, the keyboard's 🎤 dictation works in the box.
// The chat stays while the tab is open (sessionStorage), never saved anywhere else.

import { Fragment, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { BigButton, Sheet } from "@/app/ui";
import { CwNowAddSheet } from "@/app/board/cw-now-task";
import type { PickedAccount } from "./AccountPickerField";
import SpeakButton from "./speak-button";
import { looksSpanish, readAloudOn, speak, stopSpeaking, unlockSpeech } from "./muse-voice";

type Proposal =
  | { type: "open"; href: string; label: string }
  | { type: "note"; account: PickedAccount; text: string; label: string }
  | { type: "pin"; account: PickedAccount | null; text: string; square: string; squares: { id: string; name: string; texts: boolean }[]; label: string }
  | { type: "cwnow"; account: PickedAccount; text: string; label: string };

type Message =
  | { who: "me"; text: string }
  | {
      who: "muse";
      text: string;
      help: { id: string; title: string }[];
      action: Proposal | null;
      actionState?: "yes" | "no" | "busy" | "failed";
      note?: string;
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

/** Who the pin texts, the same rule as a normal pin: the square's manager, unless it's your own square or they have no phone. */
function pinTextLine(pin: Extract<Proposal, { type: "pin" }>): string {
  if (!pin.square) return "It goes in the Office square. No text is sent.";
  const square = pin.squares.find((s) => s.id === pin.square);
  if (!square) return "";
  return square.texts ? `This will text ${square.name}.` : `No text is sent (your own square, or ${square.name} has no phone on file).`;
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
  const [cwNow, setCwNow] = useState<{ account: PickedAccount; text: string; index: number } | null>(null);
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
      setMessages((current) => [...current, { who: "muse", text: reply, help: data.help ?? [], action: data.action ?? null, language, sid }]);
      if (await readAloudOn()) void speak(reply, language, sid);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Muse did not answer. Check the signal and try again.");
      setQuestion(text);
      setMessages((current) => current.slice(0, -1));
    } finally {
      setBusy(false);
    }
  }

  /** Yes on a card. */
  async function yes(index: number, action: Proposal) {
    if (action.type === "open") {
      update(index, { actionState: "yes" });
      onClose();
      router.push(action.href);
      return;
    }
    if (action.type === "cwnow") {
      setCwNow({ account: action.account, text: action.text, index });
      return;
    }
    update(index, { actionState: "busy" });
    try {
      // A pin is the normal Pin Board pin (app/api/board): it texts the square's manager like any pin. A note goes to app/api/ask-muse/act (no email).
      const response =
        action.type === "pin"
          ? await fetch("/api/board", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "pin", text: action.text, square: action.square, box: action.square ? "" : "office", accountId: action.account?.id ?? "", accountName: action.account?.name ?? "", notes: "From Ask Muse" }),
            })
          : await fetch("/api/ask-muse/act", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ type: "note", accountId: action.account.id, text: action.text }),
            });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!data.success) throw new Error(data.error || "That did not save.");
      update(index, { actionState: "yes", note: action.type === "note" ? "Note added ✓" : "Pinned ✓" });
    } catch (err) {
      update(index, { actionState: "failed", note: err instanceof Error ? err.message : "That did not save." });
    }
  }

  function setSquare(index: number, square: string) {
    setMessages((current) => current.map((m, i) => (i === index && m.who === "muse" && m.action?.type === "pin" ? { ...m, action: { ...m.action, square } } : m)));
  }

  return (
    <>
      <Sheet
        open={open && cwNow === null}
        title="Ask Muse"
        text={account ? `How to do things here, or about our data. Account: ${account.name}.` : "How to do things here, or about our data."}
        onClose={onClose}
      >
        <div className="ask-muse">
          {messages.length === 0 ? (
            <p className="ui-muted">
              Try: &ldquo;How do I add an extra job?&rdquo; · &ldquo;Which of my accounts weren&apos;t visited in 30 days?&rdquo; · &ldquo;Pin a reminder to call this customer.&rdquo;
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
                  {message.action ? (
                    <div className="ask-muse-card" role="group" aria-label="Muse suggests">
                      <p className="ui-strong">{message.action.label}</p>
                      {"text" in message.action ? <p className="ask-muse-quote">&ldquo;{message.action.text}&rdquo;</p> : null}
                      {message.action.type === "pin" && !message.actionState ? (
                        <label className="ui-field">
                          <span className="ui-label">Whose square</span>
                          <select className="ui-input" value={message.action.square} onChange={(event) => setSquare(index, event.target.value)}>
                            <option value="">Office</option>
                            {message.action.squares.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : null}
                      {message.action.type === "pin" ? <p className="ui-strong">{pinTextLine(message.action)}</p> : null}
                      {message.note ? <p role="status">{message.note}</p> : null}
                      {!message.actionState || message.actionState === "failed" || message.actionState === "busy" ? (
                        <div className="ui-actions-row">
                          <BigButton busy={message.actionState === "busy"} busyLabel="Saving…" disabled={message.actionState === "busy"} onClick={() => void yes(index, message.action!)}>
                            Yes
                          </BigButton>
                          <BigButton kind="second" disabled={message.actionState === "busy"} onClick={() => update(index, { actionState: "no", note: "Not done." })}>
                            No
                          </BigButton>
                        </div>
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
          <p className="ui-muted">Muse is AI: check before acting. It answers how-to questions only from Help, and does nothing until you tap Yes.</p>
        </div>
      </Sheet>

      {/* The filled-in CW Now form: it sends only when "Send to team" is tapped there. */}
      <CwNowAddSheet
        open={cwNow !== null}
        onClose={() => setCwNow(null)}
        onAdded={() => {
          if (cwNow) update(cwNow.index, { actionState: "yes", note: "Sent to CW Now ✓" });
          setCwNow(null);
        }}
        presetAccount={cwNow?.account ?? null}
        presetTask={cwNow?.text ?? ""}
      />
    </>
  );
}
