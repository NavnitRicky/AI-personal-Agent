// Play an audio blob (MP3 from /api/voice/speak) and stop it on demand.
let currentAudio = null;

export function playAudioBlob(blob) {
  stopAudio();
  const url = URL.createObjectURL(blob);
  currentAudio = new Audio(url);
  currentAudio.onended = () => URL.revokeObjectURL(url);
  return currentAudio.play();
}

export function stopAudio() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
}
