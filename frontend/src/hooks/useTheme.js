import { useEffect, useState } from 'react';

// Dark (default) / light theme. Toggles the `dark` class on <html>,
// which flips the semantic colour tokens in global.css, and remembers
// the choice in localStorage.
export function useTheme() {
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('mypersonalai-theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('mypersonalai-theme', theme);
    } catch {
      /* storage unavailable (private mode) */
    }
  }, [theme]);

  return { theme, setTheme };
}
