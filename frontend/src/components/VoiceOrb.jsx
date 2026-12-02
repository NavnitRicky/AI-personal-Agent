import { motion } from 'framer-motion';
import { Mic } from 'lucide-react';

// Voice orb + waveform driven by the REAL microphone level
// (audioLevel 0..1 from useVoice's AnalyserNode). When the mic is
// silent the bars sit flat; when you speak they move with your voice.
// Nothing here is a fake animation.
export default function VoiceOrb({ level = 0, active = false }) {
  const bars = Array.from({ length: 24 }, (_, i) => i);
  return (
    <div className="flex flex-col items-center gap-6">
      <motion.div
        animate={{ scale: active ? 1 + level * 0.18 : 1 }}
        transition={{ type: 'spring', stiffness: 300, damping: 20 }}
        className={`flex h-28 w-28 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-blue-500 text-white shadow-2xl shadow-violet-500/40 ${
          active ? 'animate-pulse-ring' : ''
        }`}
      >
        <Mic className="h-11 w-11" />
      </motion.div>

      {/* Sound-wave visualization from the live mic level */}
      <div className="flex h-12 items-center gap-[3px]" aria-hidden="true">
        {bars.map((i) => {
          const factor = 0.35 + 0.65 * Math.abs(Math.sin(i * 1.7));
          const height = 5 + level * factor * 44;
          return (
            <span
              key={i}
              className="w-[3px] rounded-full bg-gradient-to-t from-violet-500 to-blue-400 transition-[height] duration-100"
              style={{ height: `${height}px`, opacity: 0.35 + level * 0.65 }}
            />
          );
        })}
      </div>
    </div>
  );
}
