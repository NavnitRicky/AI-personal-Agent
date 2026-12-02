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

export function speakWithBrowserVoice(text) {
  stopAudio();
  if (!('speechSynthesis' in window)) {
    throw new Error('Browser speech is not supported in this browser. Try Chrome.');
  }
  if (!text || !text.trim()) return Promise.resolve();
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 1;
  utterance.pitch = 1;
  return new Promise((resolve, reject) => {
    utterance.onend = resolve;
    utterance.onerror = (e) => reject(new Error(e.error || 'Browser speech failed'));
    window.speechSynthesis.speak(utterance);
  });
}

export function stopAudio() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}
