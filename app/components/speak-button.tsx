"use client";

// 🔊 on a Muse reply: reads it aloud in Muse's voice (./muse-voice.ts); tap
// again to stop. Hidden where the browser can't speak.

import { useSyncExternalStore } from "react";
import type { Language } from "@/lib/assistant/speak";
import { nowSpeaking, onSpeakingChange, speak, speechAvailable, stopSpeaking } from "./muse-voice";

const never = () => () => {};

export default function SpeakButton({ id, text, language }: { id: string; text: string; language: Language }) {
  const can = useSyncExternalStore(never, speechAvailable, () => false);
  const speaking = useSyncExternalStore(onSpeakingChange, () => nowSpeaking() === id, () => false);

  if (!can) return null;
  return (
    <button
      type="button"
      className="ui-btn ui-btn-quiet muse-speak"
      aria-label={speaking ? "Stop reading" : "Read aloud"}
      title={speaking ? "Stop reading" : "Read aloud"}
      onClick={() => (speaking ? stopSpeaking() : void speak(text, language, id))}
    >
      <span aria-hidden="true">{speaking ? "⏹" : "🔊"}</span>
      <span>{speaking ? "Stop" : "Listen"}</span>
    </button>
  );
}
