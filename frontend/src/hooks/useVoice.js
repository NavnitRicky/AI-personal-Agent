import { useCallback, useRef, useState } from 'react';

// Record from the microphone with MediaRecorder.
// Returns { isRecording, startRecording, stopRecording } — stop returns the audio Blob.
export function useVoice() {
  const [isRecording, setIsRecording] = useState(false);
  const mediaRecorderRef = useRef(null);
  const chunksRef = useRef([]);

  const startRecording = useCallback(async () => {
    // Guard: ignore a second press while already recording (pointer
    // events can fire twice on some browsers / touch screens).
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // Pick a mime type the browser actually supports, so Groq Whisper
    // gets a file it can read. Chrome: audio/webm, Safari: audio/mp4.
    const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
      .find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t));
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    mediaRecorderRef.current = recorder;
    chunksRef.current = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data); };
    recorder.start(250);
    setIsRecording(true);
  }, []);

  const stopRecording = useCallback(() => new Promise((resolve) => {
    const recorder = mediaRecorderRef.current;
    if (!recorder) return resolve(null);
    // Guard: already stopped (e.g. pointer-up + pointer-leave both fired).
    if (recorder.state === 'inactive') {
      setIsRecording(false);
      return resolve(new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' }));
    }
    recorder.onstop = () => {
      recorder.stream.getTracks().forEach((t) => t.stop());
      setIsRecording(false);
      resolve(new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' }));
    };
    recorder.onerror = () => {
      recorder.stream.getTracks().forEach((t) => t.stop());
      setIsRecording(false);
      resolve(new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' }));
    };
    try { recorder.stop(); } catch { resolve(null); }
  }), []);

  return { isRecording, startRecording, stopRecording };
}
