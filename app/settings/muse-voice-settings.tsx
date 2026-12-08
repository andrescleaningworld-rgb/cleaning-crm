"use client";

// Settings -> Muse's voice (app/components/muse-voice.ts, /api/muse-voice).
//   Everyone: "Read replies aloud" (their own, off by default): Ask Muse and
//   the Summary speak their answer by themselves. The 🔊 button works either way.
//   The owner: Muse's voice in English and in Spanish, picked from the voices
//   on this device ("Automatic" = the best female voice on each device), and
//   the speed. A device without the picked voice uses the automatic one.

import { useEffect, useState, useSyncExternalStore } from "react";
import { deviceVoices, FEMALE_VOICES, loadVoiceSettings, pickVoice, speak, speechAvailable, stopSpeaking, type VoiceSettings } from "@/app/components/muse-voice";

const SAMPLE = {
  en: "Hi, I'm Muse. You have three open complaints today.",
  es: "Hola, soy Muse. Hoy tienes tres quejas abiertas.",
} as const;

const SPEEDS = [
  { value: 85, label: "Slow" },
  { value: 100, label: "Normal" },
  { value: 115, label: "Fast" },
];

export default function MuseVoiceSettings() {
  const [readAloud, setReadAloud] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [voice, setVoice] = useState<VoiceSettings>({ enVoice: "", esVoice: "", speed: 100 });
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const can = useSyncExternalStore(() => () => {}, speechAvailable, () => false);
  const [saved, setSaved] = useState("");

  useEffect(() => {
    let alive = true;
    void loadVoiceSettings(true).then((loaded) => {
      if (!alive) return;
      setReadAloud(loaded.readAloud);
      setIsOwner(loaded.isOwner);
      setVoice(loaded.voice);
    });
    void deviceVoices().then((list) => alive && setVoices(list));
    return () => {
      alive = false;
      stopSpeaking();
    };
  }, []);

  async function save(body: Record<string, unknown>, done: string) {
    setSaved("");
    try {
      const response = await fetch("/api/muse-voice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!response.ok || !data.success) throw new Error(data.error || "That did not save. Try again.");
      await loadVoiceSettings(true);
      setSaved(done);
    } catch (err) {
      setSaved(err instanceof Error ? err.message : "That did not save. Try again.");
    }
  }

  function changeVoice(change: Partial<VoiceSettings>) {
    const next = { ...voice, ...change };
    setVoice(next);
    void save({ action: "voice", ...next }, "Saved ✓");
  }

  const options = (language: "en" | "es") => {
    const list = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith(language));
    const female = (v: SpeechSynthesisVoice) => FEMALE_VOICES[language].some((name) => `${v.name} ${v.voiceURI}`.toLowerCase().includes(name));
    return [...list].sort((a, b) => Number(female(b)) - Number(female(a)) || a.name.localeCompare(b.name));
  };
  const automatic = (language: "en" | "es") => pickVoice(voices, language)?.name ?? "the device's own voice";

  return (
    <div className="ui-card" style={{ marginTop: 16 }}>
      <h2 className="ui-card-title">Muse&apos;s voice</h2>
      {!can ? <p className="ui-muted">This browser can&apos;t speak. The 🔊 buttons don&apos;t show here.</p> : null}
      <label className="ui-check">
        <input
          type="checkbox"
          checked={readAloud}
          onChange={(event) => {
            setReadAloud(event.target.checked);
            void save({ action: "readAloud", on: event.target.checked }, event.target.checked ? "Muse will read replies aloud ✓" : "Off ✓");
          }}
        />
        <span>Read replies aloud</span>
      </label>
      <p className="ui-muted">Just for you, on every device. Ask Muse and the Summary say their answer as it comes. The 🔊 Listen button on each reply works either way.</p>

      {isOwner && can ? (
        <div className="ui-stack" style={{ marginTop: 12 }}>
          <p className="ui-strong">The voice (owner only)</p>
          <p className="ui-muted">
            Picked from the voices on this device. A phone or computer that doesn&apos;t have it uses the best female voice it has. Voices are the device&apos;s own: nothing is sent
            anywhere.
          </p>
          {(["en", "es"] as const).map((language) => (
            <div key={language} className="ui-stack">
              <label className="ui-field">
                <span className="ui-label">{language === "en" ? "English" : "Spanish"}</span>
                <select
                  className="ui-input"
                  value={options(language).find((v) => v.name.startsWith(language === "en" ? voice.enVoice : voice.esVoice) && (language === "en" ? voice.enVoice : voice.esVoice))?.name ?? ""}
                  onChange={(event) => changeVoice(language === "en" ? { enVoice: event.target.value.slice(0, 40) } : { esVoice: event.target.value.slice(0, 40) })}
                >
                  <option value="">Automatic (here: {automatic(language)})</option>
                  {options(language).map((v) => (
                    <option key={v.voiceURI} value={v.name}>
                      {v.name} ({v.lang})
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <button type="button" className="ui-btn ui-btn-second" onClick={() => void speak(SAMPLE[language], language, `sample-${language}`)}>
                  🔊 Try {language === "en" ? "English" : "Spanish"}
                </button>
              </div>
            </div>
          ))}
          <label className="ui-field">
            <span className="ui-label">Speed</span>
            <select className="ui-input" value={voice.speed} onChange={(event) => changeVoice({ speed: Number(event.target.value) })}>
              {SPEEDS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      <p className="ui-savestatus ui-savestatus-saved" role="status" aria-live="polite">
        {saved}
      </p>
    </div>
  );
}
