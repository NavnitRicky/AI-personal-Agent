import { useCallback, useRef, useState } from 'react';

// Record from the microphone with MediaRecorder.
// Returns { isRecording, startRecording, stopRecording } — stop returns the audio Blob.
export function useVoice() {
  const [isRecording, setIsRecording] = useState(false);
  const mediaRecorderRef = useRef(null);
  const chunksRef = useRef([]);

  const startRecording = useCallback(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    mediaRecorderRef.current = recorder;
    chunksRef.current = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data); };
    recorder.start();
    setIsRecording(true);
  }, []);

  const stopRecording = useCallback(() => new Promise((resolve) => {
    const recorder = mediaRecorderRef.current;
    if (!recorder) return resolve(null);
    recorder.onstop = () => {
      recorder.stream.getTracks().forEach((t) => t.stop());
      setIsRecording(false);
      resolve(new Blob(chunksRef.current, { type: 'audio/webm' }));
    };
    recorder.stop();
  }), []);

  return { isRecording, startRecording, stopRecording };
}
