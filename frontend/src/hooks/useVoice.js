import { useCallback, useEffect, useRef, useState } from 'react';

// Record from the microphone with MediaRecorder.
// Returns { isRecording, startRecording, stopRecording,
//   startAutoListen, stopAutoListen } — stop returns the audio Blob.
export function useVoice() {
  const [isRecording, setIsRecording] = useState(false);
  // Microphone permission: 'unknown' | 'granted' | 'denied' |
  // 'prompt' | 'unsupported'. Tracked live via the Permissions API
  // where available, and updated from getUserMedia outcomes.
  const [micPermission, setMicPermission] = useState(
    typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia ? 'unknown' : 'unsupported'
  );
  useEffect(() => {
    let status = null;
    let cancelled = false;
    if (navigator.permissions?.query) {
      navigator.permissions.query({ name: 'microphone' }).then((st) => {
        if (cancelled) return;
        status = st;
        setMicPermission(st.state);
        st.onchange = () => setMicPermission(st.state);
      }).catch(() => { /* Permissions API unavailable — getUserMedia decides */ });
    }
    return () => { cancelled = true; if (status) status.onchange = null; };
  }, []);
  // Live mic level, 0..1, from the real microphone audio (AnalyserNode
  // RMS). Used by the voice orb / waveform — never a fake animation.
  // 0 when not listening.
  const [audioLevel, setAudioLevel] = useState(0);
  const mediaRecorderRef = useRef(null);
  const chunksRef = useRef([]);
  // Guards a stop so a second release event (pointer-up + pointer-leave
  // both firing, or a double call) cannot return the same audio twice
  // and send the same message twice.
  const stoppingRef = useRef(false);
  const levelRef = useRef(null);

  // Attach an AnalyserNode to a mic stream and report its RMS level
  // ~10x per second. Returns a cleanup function.
  const attachLevelMeter = (stream) => {
    try {
      const audioContext = new (window.AudioContext || window.webkitAudioContext)();
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const timer = setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        setAudioLevel(Math.min(1, rms * 4));
      }, 100);
      levelRef.current = { audioContext, timer };
    } catch {
      /* analyser unavailable — level stays 0, recording still works */
    }
  };

  const detachLevelMeter = () => {
    const level = levelRef.current;
    levelRef.current = null;
    if (!level) return;
    clearInterval(level.timer);
    try { level.audioContext.close(); } catch { /* already closed */ }
    setAudioLevel(0);
  };

  const pickMimeType = () =>
    ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
      .find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t));

  const startRecording = useCallback(async () => {
    // Guard: ignore a second press while already recording (pointer
    // events can fire twice on some browsers / touch screens).
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') return;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      setMicPermission('granted');
    } catch (err) {
      if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) setMicPermission('denied');
      throw err;
    }
    // Pick a mime type the browser actually supports, so Groq Whisper
    // gets a file it can read. Chrome: audio/webm, Safari: audio/mp4.
    const mimeType = pickMimeType();
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    mediaRecorderRef.current = recorder;
    chunksRef.current = [];
    stoppingRef.current = false;
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data); };
    recorder.start(250);
    attachLevelMeter(stream);
    setIsRecording(true);
  }, []);

  const stopRecording = useCallback(() => new Promise((resolve) => {
    const recorder = mediaRecorderRef.current;
    // No recorder, or already stopped / stopping: nothing new to send.
    // Returning null (not the old blob) is what stops duplicate sends.
    if (!recorder || recorder.state === 'inactive' || stoppingRef.current) return resolve(null);
    stoppingRef.current = true;
    const finish = (blob) => {
      try { recorder.stream.getTracks().forEach((t) => t.stop()); } catch { /* already stopped */ }
      detachLevelMeter();
      mediaRecorderRef.current = null;
      chunksRef.current = [];
      setIsRecording(false);
      resolve(blob);
    };
    recorder.onstop = () => finish(new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' }));
    recorder.onerror = () => finish(new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' }));
    try { recorder.stop(); } catch { finish(null); }
  }), []);

  // --- Hands-free: auto-detect sound, no mic button needed. ---
  // Listens to the mic continuously. When sound rises above the
  // threshold it starts recording; after ~1.4s of silence it stops and
  // hands the audio blob to onSpeech(blob), then stops listening
  // (the caller restarts it when idle again, so the assistant's own
  // spoken reply is never picked up as a new message).
  const autoRef = useRef(null);

  const stopAutoListen = useCallback(() => {
    const auto = autoRef.current;
    autoRef.current = null;
    if (!auto) return;
    clearInterval(auto.timer);
    try {
      if (auto.recorder && auto.recorder.state !== 'inactive') auto.recorder.stop();
    } catch { /* already stopped */ }
    try { auto.stream.getTracks().forEach((t) => t.stop()); } catch { /* already stopped */ }
    try { auto.audioContext.close(); } catch { /* already closed */ }
    setIsRecording(false);
    setAudioLevel(0);
  }, []);

  const startAutoListen = useCallback(async (onSpeech) => {
    if (autoRef.current) return; // already listening
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      setMicPermission('granted');
    } catch (err) {
      if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) setMicPermission('denied');
      throw err;
    }
    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const mimeType = pickMimeType();
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    const auto = {
      stream, audioContext, analyser, recorder,
      timer: null, chunks: [], recording: false, lastLoudAt: 0, loudFrames: 0,
    };
    autoRef.current = auto;
    recorder.ondataavailable = (e) => { if (e.data.size > 0) auto.chunks.push(e.data); };
    recorder.onstop = () => {
      const blob = new Blob(auto.chunks, { type: recorder.mimeType || 'audio/webm' });
      auto.chunks = [];
      auto.recording = false;
      setIsRecording(false);
      // Stop listening now; the caller restarts it once the reply is
      // done, so we never record our own spoken reply.
      stopAutoListen();
      onSpeech(blob);
    };
    const data = new Uint8Array(analyser.fftSize);
    auto.timer = setInterval(() => {
      if (!autoRef.current) return;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / data.length);
      setAudioLevel(Math.min(1, rms * 4));
      const now = Date.now();
      if (!auto.recording) {
        // Two loud frames in a row before starting, so a single click
        // or background noise does not trigger a recording.
        if (rms > 0.025) {
          auto.loudFrames += 1;
          if (auto.loudFrames >= 2) {
            auto.recording = true;
            auto.lastLoudAt = now;
            try { recorder.start(250); } catch { /* already started */ }
            setIsRecording(true);
          }
        } else {
          auto.loudFrames = 0;
        }
      } else {
        if (rms > 0.025) auto.lastLoudAt = now;
        // ~1.4s of silence ends the sentence.
        if (now - auto.lastLoudAt > 1400) {
          try { recorder.stop(); } catch { /* already stopped */ }
        }
      }
    }, 100);
  }, [stopAutoListen]);

  return { isRecording, audioLevel, micPermission, startRecording, stopRecording, startAutoListen, stopAutoListen };
}
