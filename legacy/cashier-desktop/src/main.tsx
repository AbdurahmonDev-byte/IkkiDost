import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';

/** Never leave a blank window: show the error and a reload button instead. */
class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{ display: 'flex', height: '100%', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, fontFamily: 'sans-serif' }}>
        <p style={{ fontSize: 20, fontWeight: 700 }}>Xatolik yuz berdi</p>
        <p style={{ color: '#a33', maxWidth: 600, textAlign: 'center' }}>{this.state.error.message}</p>
        <button
          onClick={() => window.location.reload()}
          style={{ height: 56, padding: '0 32px', fontSize: 18, fontWeight: 700, borderRadius: 12, background: '#1d5c3f', color: '#fff', border: 0 }}
        >
          Qayta yuklash
        </button>
      </div>
    );
  }
}
import './index.css';

const client = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false },
  },
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={client}>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </QueryClientProvider>
  </React.StrictMode>,
);
