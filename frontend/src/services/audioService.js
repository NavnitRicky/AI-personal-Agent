// Speak a reply with the browser's built-in voice (free, no API key).
// Uses window.speechSynthesis — works in Chrome / Edge and in Electron.
// Play an audio blob (MP3 from /api/voice/speak) and stop it on demand.
let currentAudio = null;

export function playAudioBlob(blob) {
  stopAudio();
  const url = URL.createObjectURL(blob);
  currentAudio = new Audio(url);
  currentAudio.onended = () => URL.revokeObjectURL(url);
  return currentAudio.play();
}

function speakOne(text, { rate = 1, pitch = 1, voiceName = '' } = {}) {
  return new Promise((resolve) => {
    const synth = window.speechSynthesis;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = rate;
    utterance.pitch = pitch;
    // Use the voice the user picked in Settings, if it exists;
    // otherwise pick an English voice, otherwise use the default.
    const voices = synth.getVoices();
    const voice = (voiceName && voices.find((v) => v.name === voiceName))
      || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('en'));
    if (voice) utterance.voice = voice;
    let done = false;
    // Fallback: Chrome sometimes never fires onend for a chunk.
    const timer = setTimeout(finish, Math.max(4000, text.length * 150));
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    }
    utterance.onend = finish;
    // 'interrupted' / 'canceled' just means speech was stopped — it is
    // not a chat failure, so resolve instead of rejecting. The reply
    // text is already shown in the chat.
    utterance.onerror = finish;
    synth.speak(utterance);
  });
}

// Generation counter: stopAudio() bumps it, and the chunk loop
// checks it between sentences. Without this, stopping cancelled the
// current sentence but the loop happily spoke the next one.
let speechGeneration = 0;

export function splitForSpeech(text) {
  return (text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [text]).map((c) => c.trim()).filter(Boolean);
}

export async function speakWithBrowserVoice(text, options = {}) {
  if (!('speechSynthesis' in window)) {
    throw new Error('Browser speech is not supported in this browser. Try Chrome.');
  }
  if (!text || !text.trim()) return;
  const generation = ++speechGeneration;
  const synth = window.speechSynthesis;
  // Only cancel if something is actually speaking. Calling cancel()
  // right before speak() is what caused Chrome to fire 'interrupted'
  // on the new utterance — cancel is async, so wait a moment after it.
  if (synth.speaking || synth.pending) {
    synth.cancel();
    await new Promise((r) => setTimeout(r, 150));
  }
  // Speak sentence by sentence: Chrome often interrupts one long
  // utterance, but short chunks play through reliably.
  for (const piece of splitForSpeech(text)) {
    if (generation !== speechGeneration) return; // interrupted
    await speakOne(piece, options);
  }
}

export function stopAudio() {
  speechGeneration += 1; // queued sentences must not resume
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}
