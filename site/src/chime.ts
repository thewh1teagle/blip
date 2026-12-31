/** Plays three soft notes. Returns a function that stops them. */
export function chime(onEnd: () => void): () => void {
  const audio = new AudioContext();
  const notes = [659.25, 783.99, 1046.5];
  notes.forEach((frequency, i) => {
    const at = audio.currentTime + i * 0.16;
    const tone = new OscillatorNode(audio, { type: "sine", frequency });
    const gain = new GainNode(audio, { gain: 0 });
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.16, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 1.2);
    tone.connect(gain).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 1.25);
  });
  const timer = setTimeout(() => { void audio.close(); onEnd(); }, 1650);
  return () => { clearTimeout(timer); if (audio.state !== "closed") void audio.close(); };
}
