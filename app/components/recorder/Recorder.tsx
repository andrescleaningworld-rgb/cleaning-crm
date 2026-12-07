"use client";

// The Recorder (floating Muse panel and the account page's Recordings card).
//   1. Record in the browser (big Start / Stop, red timer) or Upload an audio file.
//   2. The browser cuts the sound into 2-minute WAV pieces (./audio.ts); each
//      goes to /api/recordings/transcribe (Meta's speech-to-text), already
//      while recording.
//   3. Muse writes a summary, action items and what the customer asked for
//      (/api/recordings/notes).
//   4. Staff read it first. Nothing is saved until Save. The transcript and
//      notes are always saved; the audio only when "Keep the audio?" is Yes
//      (default No), and then only in the private file store.
//   Each action item: 📌 Pin (one tap, the manager's Pin Board square), or
//   CW Now task (opens the filled-in CW Now form; it never sends by itself).
//
// Cost: about $0.003 a minute of audio + about $0.0064 for Muse's notes
// (10 minutes ≈ $0.04, 60 minutes ≈ $0.20). Max 60 minutes recorded, 30
// minutes / 100 MB uploaded.

import { useEffect, useRef, useState } from "react";
import { upload } from "@vercel/blob/client";
import { BigButton, Sheet } from "@/app/ui";
import AccountPickerField, { type PickedAccount } from "@/app/components/AccountPickerField";
import { CwNowAddSheet } from "@/app/board/cw-now-task";
import { filePieces, fileSeconds, keepScreenOn, MAX_RECORD_SECONDS, MAX_UPLOAD_BYTES, MAX_UPLOAD_SECONDS, startRecording, type LiveRecording } from "./audio";

type Notes = { summary: string; actionItems: string[]; customerAsks: string[] };
type Stage = "choose" | "recording" | "working" | "review" | "saved";
type Piece = { index: number; text: string | null; failed: boolean };

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const safeName = (name: string) => name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-80) || "audio";

/** One piece to text, with up to 3 tries when Muse is busy or the signal drops. */
async function transcribePiece(wav: Uint8Array): Promise<string | null> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch("/api/recordings/transcribe", { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav.slice().buffer as ArrayBuffer });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; text?: string };
      if (data.success) return data.text ?? "";
      if (response.status !== 429 && response.status < 500) return null;
    } catch {
      // the signal dropped: try again
    }
    await wait(2000 * 2 ** attempt);
  }
  return null;
}

export default function RecorderSheet({ open, onClose, account: presetAccount, onSaved }: { open: boolean; onClose: () => void; account: PickedAccount | null; onSaved?: () => void }) {
  const [account, setAccount] = useState<PickedAccount | null>(presetAccount);
  const [stage, setStage] = useState<Stage>("choose");
  const [source, setSource] = useState<"recorded" | "uploaded">("recorded");
  const [seconds, setSeconds] = useState(0);
  const [pieces, setPieces] = useState<Piece[]>([]);
  const [message, setMessage] = useState("");
  const [notes, setNotes] = useState<Notes | null>(null);
  const [notesBusy, setNotesBusy] = useState(false);
  const [keepAudio, setKeepAudio] = useState(false);
  const [saving, setSaving] = useState("");
  const [pinned, setPinned] = useState<Record<number, "busy" | "done" | "failed">>({});
  const [cwNowTask, setCwNowTask] = useState<string | null>(null);
  const live = useRef<LiveRecording | null>(null);
  const releaseScreen = useRef<() => void>(() => {});
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pieceCount = useRef(0);
  /** Each piece's words by its number, as they come back (what Muse reads). */
  const texts = useRef<string[]>([]);
  const audioFile = useRef<Blob | null>(null);
  const draftKey = useRef("");

  // Each time it opens: a fresh start for the account it was opened for.
  useEffect(() => {
    if (!open) return;
    setAccount(presetAccount);
    setStage("choose");
    setSeconds(0);
    setPieces([]);
    setMessage("");
    setNotes(null);
    setKeepAudio(false);
    setSaving("");
    setPinned({});
    pieceCount.current = 0;
    texts.current = [];
    audioFile.current = null;
    queue.current = Promise.resolve();
    draftKey.current = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    // presetAccount is read once per opening on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Recording or not yet saved: the browser asks before the page is left.
  const unsaved = stage === "recording" || stage === "working" || stage === "review";
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  // Stop the microphone if the sheet goes away mid-recording.
  useEffect(
    () => () => {
      void live.current?.stop();
      releaseScreen.current();
    },
    []
  );

  /** A new piece: queued, so pieces are sent one after another, in order. */
  function addPiece(wav: Uint8Array) {
    const index = pieceCount.current++;
    setPieces((current) => [...current, { index, text: null, failed: false }]);
    queue.current = queue.current.then(async () => {
      const text = await transcribePiece(wav);
      texts.current[index] = text ?? "";
      setPieces((current) => current.map((piece) => (piece.index === index ? { ...piece, text: text ?? "", failed: text === null } : piece)));
    });
  }

  async function record() {
    setMessage("");
    setSource("recorded");
    try {
      releaseScreen.current = await keepScreenOn();
      live.current = await startRecording({
        onPiece: addPiece,
        onSeconds: (s) => {
          setSeconds(s);
          if (s >= MAX_RECORD_SECONDS) void stop("That's the 60-minute limit, so the recording stopped. Everything up to here is kept.");
        },
        onStopped: (why) => void stop(`${why} Everything recorded up to then is kept.`),
      });
      setStage("recording");
    } catch (error) {
      releaseScreen.current();
      const denied = error instanceof Error && /denied|allowed|permission/i.test(error.name + error.message);
      setMessage(denied ? "The microphone is not allowed. Allow it for this site in the browser's settings, or use Upload." : "Recording could not start. Try Upload instead.");
    }
  }

  async function stop(note = "") {
    const recording = live.current;
    live.current = null;
    releaseScreen.current();
    if (!recording) return;
    setStage("working");
    if (note) setMessage(note);
    audioFile.current = await recording.stop();
    await finish();
  }

  async function uploadFile(file: File | undefined) {
    if (!file) return;
    setMessage("");
    setSource("uploaded");
    if (file.size > MAX_UPLOAD_BYTES) return setMessage("That file is over 100 MB. Trim it or split it in Voice Memos first.");
    const length = await fileSeconds(file);
    if (length !== null && length > MAX_UPLOAD_SECONDS) return setMessage(`That recording is ${clock(length)} long. Uploads can be 30 minutes at most (a longer one can crash the browser on iPhone). Split it in Voice Memos first.`);
    setStage("working");
    audioFile.current = file;
    try {
      const total = await filePieces(file, addPiece);
      setSeconds(total);
      await finish();
    } catch {
      setStage("choose");
      setMessage("That file could not be read. Try an .m4a, .mp3 or .wav file.");
    }
  }

  /** All pieces back, then Muse's notes. */
  async function finish() {
    await queue.current;
    setStage("review");
    await askNotes();
  }

  // Pieces in order; the transcript is what came back.
  const transcript = pieces
    .filter((piece) => piece.text)
    .map((piece) => piece.text)
    .join(" ")
    .trim();
  const failedPieces = pieces.filter((piece) => piece.failed).length;
  const donePieces = pieces.filter((piece) => piece.text !== null).length;

  async function askNotes() {
    setNotesBusy(true);
    setNotes(null);
    try {
      const words = texts.current.filter(Boolean).join(" ").trim();
      if (!words) {
        setMessage((m) => m || "No words came through. Nothing to read.");
        return;
      }
      const response = await fetch("/api/recordings/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ transcript: words, accountName: account?.name ?? "" }) });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string; notes?: Notes };
      if (data.success && data.notes) setNotes(data.notes);
      else setMessage(data.error || "Muse did not answer. The transcript can still be saved.");
    } catch {
      setMessage("Muse did not answer. The transcript can still be saved.");
    } finally {
      setNotesBusy(false);
    }
  }

  async function pin(index: number, text: string) {
    if (!account) return;
    setPinned((current) => ({ ...current, [index]: "busy" }));
    try {
      const response = await fetch("/api/recordings/pin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: account.id, text, key: `${draftKey.current}-${index}` }) });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean };
      setPinned((current) => ({ ...current, [index]: data.success ? "done" : "failed" }));
    } catch {
      setPinned((current) => ({ ...current, [index]: "failed" }));
    }
  }

  async function save() {
    if (!account) return setMessage("Pick the account first.");
    if (!transcript) return setMessage("There is no transcript to save.");
    setMessage("");
    try {
      let audio: { url: string; contentType: string; size: number } | null = null;
      if (keepAudio && audioFile.current) {
        setSaving("Keeping the audio…");
        const file = audioFile.current;
        const type = file.type || "audio/mp4";
        const extension = file instanceof File && /\.[a-z0-9]+$/i.test(file.name) ? file.name.match(/\.[a-z0-9]+$/i)![0] : type.includes("webm") ? ".webm" : type.includes("wav") ? ".wav" : type.includes("mpeg") ? ".mp3" : ".m4a";
        const name = file instanceof File ? safeName(file.name.replace(/\.[a-z0-9]+$/i, "")) : "recording";
        const blob = await upload(`recordings/${account.id.replace(/[^a-zA-Z0-9_-]/g, "_")}/${name}${extension}`, file, { access: "private", handleUploadUrl: "/api/recordings/upload", contentType: type.split(";")[0] });
        audio = { url: blob.url, contentType: type.split(";")[0], size: file.size };
      }
      setSaving("Saving…");
      const response = await fetch("/api/recordings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: account.id,
          accountName: account.name,
          source,
          durationSeconds: seconds,
          transcript,
          summary: notes?.summary ?? "",
          actionItems: notes?.actionItems ?? [],
          customerAsks: notes?.customerAsks ?? [],
          audio,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!data.success) return setMessage(data.error || "The recording did not save. Try again.");
      setStage("saved");
      onSaved?.();
    } catch (error) {
      setMessage(keepAudio ? `The audio did not upload${error instanceof Error && error.message ? ` (${error.message})` : ""}. Pick "No" to save without it, or try again.` : "The recording did not save. Check the signal and try again.");
    } finally {
      setSaving("");
    }
  }

  const recording = stage === "recording";
  return (
    <>
      <Sheet
        open={open && cwNowTask === null}
        title="Recorder"
        text={account ? `About ${account.name}` : "Pick the account this conversation is about."}
        onClose={() => {
          if (recording) void stop();
          onClose();
        }}
        closeLabel={stage === "saved" ? "Close" : recording ? "Stop and close" : "Close"}
      >
        <div className="recorder">
          {!presetAccount || stage === "choose" ? <AccountPickerField label="Account" value={account} onChange={setAccount} /> : null}

          {stage === "choose" ? (
            <>
              <BigButton onClick={record}>● Start recording</BigButton>
              <label className="ui-btn ui-btn-second recorder-upload">
                <span>Upload an audio file</span>
                <input type="file" accept="audio/*,.m4a,.mp3,.wav,.aac,.mp4" onChange={(event) => void uploadFile(event.target.files?.[0])} />
              </label>
              <p className="ui-muted">
                Up to 60 minutes recorded, or a 30-minute file. On iPhone, keep this screen open while recording: if the screen locks, recording stops (what was recorded is kept). For long meetings, record in Voice Memos and upload it.
              </p>
            </>
          ) : null}

          {recording ? (
            <div className="recorder-live" role="status" aria-live="polite">
              <p className="recorder-dot">
                <span aria-hidden="true" /> Recording {clock(seconds)}
              </p>
              <p className="ui-muted">Keep this screen open. Stops by itself at 60:00.</p>
              <BigButton onClick={() => void stop()}>■ Stop</BigButton>
            </div>
          ) : null}

          {stage === "working" ? (
            <p role="status">
              Turning speech into words… {donePieces} of {pieces.length || 1} part{pieces.length === 1 ? "" : "s"} done.
            </p>
          ) : null}

          {message ? <p role="status" className="recorder-message">{message}</p> : null}

          {stage === "review" ? (
            <>
              <p className="ui-muted">
                {source === "uploaded" ? "Uploaded" : "Recorded"} · {clock(seconds)}
                {failedPieces ? ` · ${failedPieces} part${failedPieces === 1 ? "" : "s"} (2 minutes each) did not come through` : ""}
              </p>
              {notesBusy ? <p role="status">Muse is reading it…</p> : null}
              {notes ? (
                <>
                  <h3 className="recorder-h">Summary</h3>
                  <p>{notes.summary}</p>
                  <h3 className="recorder-h">Action items</h3>
                  {notes.actionItems.length ? (
                    <ul className="recorder-items">
                      {notes.actionItems.map((item, index) => (
                        <li key={index}>
                          <span>{item}</span>
                          <span className="recorder-item-buttons">
                            <button type="button" className="recorder-small" disabled={!account || pinned[index] === "busy" || pinned[index] === "done"} onClick={() => void pin(index, item)}>
                              {pinned[index] === "done" ? "Pinned ✓" : pinned[index] === "failed" ? "📌 Try again" : "📌 Pin"}
                            </button>
                            <button type="button" className="recorder-small" disabled={!account} onClick={() => setCwNowTask(item)}>
                              CW Now task
                            </button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ui-muted">None.</p>
                  )}
                  <h3 className="recorder-h">The customer asked for (possible extra work)</h3>
                  {notes.customerAsks.length ? (
                    <ul className="recorder-items">
                      {notes.customerAsks.map((ask, index) => (
                        <li key={index}>{ask}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ui-muted">Nothing.</p>
                  )}
                  <p className="ui-muted">Made by Muse (AI) from the transcript. Check before acting.</p>
                </>
              ) : !notesBusy && transcript ? (
                <BigButton kind="second" onClick={() => void askNotes()}>
                  Ask Muse again
                </BigButton>
              ) : null}

              <details className="recorder-transcript">
                <summary>Transcript</summary>
                <p>{transcript || "No words came through."}</p>
              </details>

              <fieldset className="recorder-keep">
                <legend>Keep the audio?</legend>
                <label>
                  <input type="radio" name="keep-audio" checked={!keepAudio} onChange={() => setKeepAudio(false)} /> No, just the transcript and notes
                </label>
                <label>
                  <input type="radio" name="keep-audio" checked={keepAudio} disabled={!audioFile.current} onChange={() => setKeepAudio(true)} /> Yes, keep it (private: staff only)
                </label>
                {!audioFile.current ? <p className="ui-muted">This browser made no copy of the audio to keep.</p> : null}
              </fieldset>

              <BigButton onClick={() => void save()} busy={saving !== ""} busyLabel={saving} disabled={!account || !transcript}>
                Save to {account ? account.name : "the account"}
              </BigButton>
              <p className="ui-muted">Nothing is saved until you tap Save.</p>
            </>
          ) : null}

          {stage === "saved" ? <p role="status">Saved ✓ It&apos;s on the account page under Recordings.</p> : null}
        </div>
      </Sheet>

      {/* The filled-in CW Now form: it sends only when "Send to team" is tapped there. */}
      <CwNowAddSheet open={cwNowTask !== null} onClose={() => setCwNowTask(null)} onAdded={() => setCwNowTask(null)} presetAccount={account} presetTask={cwNowTask ?? ""} />
    </>
  );
}
