import { useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import UserMessage from './UserMessage.jsx';
import AssistantMessage from './AssistantMessage.jsx';
import WelcomeScreen from './WelcomeScreen.jsx';

function TypingIndicator() {
  return (
    <div className="flex gap-3 py-2">
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-blue-500 text-white">
        <span className="text-xs font-bold">AI</span>
      </div>
      <div className="flex items-center gap-1.5 rounded-3xl rounded-tl-lg bg-bubble-ai px-4 py-3.5">
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            className="h-2 w-2 rounded-full bg-text-3"
            animate={{ y: [0, -4, 0], opacity: [0.4, 1, 0.4] }}
            transition={{ duration: 0.9, repeat: Infinity, delay: i * 0.15 }}
          />
        ))}
      </div>
    </div>
  );
}

export default function ChatWindow({ messages, status, replyMode, onPrompt, onRegenerate, onPlayMessage, speakingIndex }) {
  const scrollRef = useRef(null);
  const nearBottomRef = useRef(true);

  // Only auto-scroll when the user is already near the bottom, so
  // reading older history is never yanked away by a new message.
  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  // Keep the latest message in view as the conversation grows.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && nearBottomRef.current) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [messages, status]);

  if (messages.length === 0 && status !== 'thinking') {
    return (
      <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 flex-1 overflow-y-auto">
        <WelcomeScreen replyMode={replyMode} onPrompt={onPrompt} />
      </div>
    );
  }

  const lastAssistantIndex = messages.map((m) => m.role).lastIndexOf('assistant');

  return (
    <div ref={scrollRef} onScroll={handleScroll} className="relative min-h-0 flex-1 overflow-y-auto" role="log" aria-live="polite" aria-label="Conversation">
      {/* Faint ambient light at the top of the conversation. */}
      <div aria-hidden className="ambient-glow absolute left-1/2 top-0 z-0 h-40 w-[36rem] max-w-full -translate-x-1/2 opacity-70" />
      <div className="relative z-10 mx-auto w-full max-w-3xl px-4 py-4">
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <motion.div key={i} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}>
              <UserMessage text={m.content} createdAt={m.createdAt} />
            </motion.div>
          ) : (
            <motion.div key={i} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}>
              <AssistantMessage
                text={m.content}
                createdAt={m.createdAt}
                isLast={i === lastAssistantIndex}
                onRegenerate={onRegenerate}
                failed={Boolean(m.failed)}
                streaming={Boolean(m.streaming)}
                isSpeaking={speakingIndex === i}
                onPlay={onPlayMessage ? () => onPlayMessage(i, m.content) : null}
              />
            </motion.div>
          )
        )}
        {status === 'thinking' && !messages.some((m) => m.streaming) && <TypingIndicator />}
      </div>
    </div>
  );
}
