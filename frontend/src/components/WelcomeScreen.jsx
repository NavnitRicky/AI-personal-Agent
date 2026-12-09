import { motion } from 'framer-motion';
import {
  Brain,
  Briefcase,
  Map,
  Search,
  Sparkles,
  Sun,
} from 'lucide-react';

// Only prompts the app can actually do. There is no email tool and
// no calendar tool, so the old "Summarize my emails" / "Schedule a
// meeting" prompts promised the impossible and were removed.
const PROMPTS = [
  { icon: Sun, label: 'Organize my day', hint: 'Your schedule, planned', text: 'Organize my day for me.' },
  { icon: Search, label: 'Research the web', hint: 'Live answers with sources', text: 'Search the latest React interview questions and give me a summary.' },
  { icon: Brain, label: 'What do you remember?', hint: 'Your saved memories', text: 'What do you remember about me?' },
  { icon: Map, label: 'Plan my next trip', hint: 'Trips, stays and routes', text: 'Plan my next trip for me.' },
  { icon: Briefcase, label: 'Help me with my work', hint: 'Drafts, research and fixes', text: 'Help me with my work.' },
];

export default function WelcomeScreen({ replyMode, onPrompt }) {
  return (
    <div className="relative mx-auto flex w-full max-w-3xl flex-col items-center px-4 pt-10 pb-6 md:pt-16">
      {/* Ambient light behind the hero — subtle, felt not seen. */}
      <div aria-hidden className="ambient-glow left-1/2 top-0 h-64 w-[32rem] max-w-full -translate-x-1/2" />
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="relative flex flex-col items-center text-center"
      >
        <div className="flex h-16 w-16 items-center justify-center rounded-3xl bg-gradient-to-br from-violet-500 to-blue-500 text-white shadow-xl shadow-violet-500/30 ring-1 ring-white/20">
          <Sparkles className="h-8 w-8" />
        </div>
        <h2 className="mt-6 text-3xl font-bold tracking-tight text-text md:text-[2.6rem] md:leading-[1.15]">
          <span className="text-gradient">Hi Navnit,</span> what can I do for you today?
        </h2>
        <p className="mt-3 max-w-md text-[15px] leading-relaxed text-text-2">
          Your personal AI assistant — speak or type, and I&apos;ll answer
          {replyMode === 'voice' ? ' out loud' : ' in text'}, remember our chats,
          and help you get things done.
        </p>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.1 }}
        className="relative mt-10 grid w-full grid-cols-1 gap-3 sm:grid-cols-2"
      >
        {PROMPTS.map(({ icon: Icon, label, hint, text }) => (
          <button
            key={label}
            type="button"
            onClick={() => onPrompt(text)}
            className="group card flex items-center gap-3 rounded-2xl p-4 text-left transition hover:-translate-y-0.5 hover:border-violet-500/50 hover:shadow-lift"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent transition group-hover:bg-violet-500 group-hover:text-white">
              <Icon className="h-4.5 w-4.5" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-text">{label}</span>
              <span className="block truncate text-xs text-text-3">{hint}</span>
            </span>
          </button>
        ))}
      </motion.div>
    </div>
  );
}
