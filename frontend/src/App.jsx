import Home from './pages/Home.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import ToastHost from './components/Toast.jsx';

export default function App() {
  return (
    <ErrorBoundary>
      <Home />
      <ToastHost />
    </ErrorBoundary>
  );
}
