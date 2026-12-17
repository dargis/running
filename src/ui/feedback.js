// Retours pendant l'effort : voix, vibrations et petits sons.
let voiceOn = true, hapticsOn = true, lang = 'fr';
let audio = null;
let voiceCache = null;

export function configureFeedback({ voice, haptics, language }) {
  if (voice != null) voiceOn = voice;
  if (haptics != null) hapticsOn = haptics;
  if (language) { lang = language; voiceCache = null; }
}

function pickVoice() {
  if (voiceCache || typeof speechSynthesis === 'undefined') return voiceCache;
  const voices = speechSynthesis.getVoices();
  const pref = lang === 'fr' ? ['fr-CA', 'fr-FR', 'fr'] : ['en-US', 'en-GB', 'en'];
  for (const p of pref) {
    const v = voices.find((x) => x.lang?.toLowerCase().startsWith(p.toLowerCase()));
    if (v) { voiceCache = v; break; }
  }
  return voiceCache;
}

/** Lit un texte à voix haute (interrompt l'annonce précédente si `urgent`). */
export function say(text, { urgent = false, force = false } = {}) {
  if ((!voiceOn && !force) || typeof speechSynthesis === 'undefined' || !text) return;
  try {
    if (urgent) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice();
    if (v) u.voice = v;
    u.lang = v?.lang || (lang === 'fr' ? 'fr-CA' : 'en-US');
    u.rate = 1.02;
    speechSynthesis.speak(u);
  } catch { /* ignore */ }
}
/** À appeler pendant un geste de l'utilisateur : débloque la voix sur iOS. */
export function unlockAudio() {
  try {
    if (typeof speechSynthesis !== 'undefined') { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); }
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch { /* ignore */ }
}

export function vibrate(pattern) {
  if (!hapticsOn) return;
  try { navigator.vibrate?.(pattern); } catch { /* ignore */ }
}

/** Bip court (décompte, tour). */
export function beep(freq = 880, dur = 0.12, vol = 0.18) {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0, audio.currentTime);
    g.gain.linearRampToValueAtTime(vol, audio.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + dur);
    o.connect(g).connect(audio.destination);
    o.start(); o.stop(audio.currentTime + dur + 0.02);
  } catch { /* ignore */ }
}
