import { AudioLines, Brain, Mic, Sparkles } from 'lucide-react';

// Small live status line shown above the composer. Only real states:
// idle, listening (mic is actually recording), thinking (waiting on
// the AI), speaking (the browser voice is speaking the reply).
const STATUS = {
  idle: { label: 'Ready', Icon: Sparkles },
  listening: { label: 'Listening…', Icon: Mic },
  thinking: { label: 'Thinking…', Icon: Brain },
  speaking: { label: 'Speaking…', Icon: AudioLines },
};

export default function StatusIndicator({ status }) {
  const { label, Icon } = STATUS[status] || STATUS.idle;
  return (
    <p className="flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium text-text-3">
      <Icon className={`h-3.5 w-3.5 ${status === 'listening' ? 'animate-pulse text-red-400' : 'text-accent'}`} />
      {label}
    </p>
  );
}
