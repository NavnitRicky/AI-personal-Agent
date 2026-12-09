// Error boundary — a render crash used to blank the whole app
// (there was no boundary at all). Now the user gets a clear message
// and a reload button instead of a white screen.
import { Component } from 'react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    // eslint-disable-next-line no-console
    console.error('MyPersonalAI render error:', error);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-4 bg-bg px-6 text-center">
          <p className="text-lg font-semibold text-text">Something went wrong on this screen.</p>
          <p className="max-w-md text-sm leading-relaxed text-text-2">
            The app hit an unexpected display error. Your chats and settings are safe — reloading
            usually fixes it.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="btn-primary rounded-xl px-5 py-2.5 text-sm font-medium shadow"
          >
            Reload the app
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
