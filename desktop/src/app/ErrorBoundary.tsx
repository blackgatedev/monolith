// Top-level safety net: a render crash anywhere shows a calm recovery screen instead of a blank window.
import { Component, type ReactNode } from 'react';

interface State { error: Error | null }

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State { return { error }; }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error('[monolith] render crash', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div style={{ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', background: 'var(--bg, #070707)', color: 'var(--text, #f2f2f2)', fontFamily: 'var(--font-sans, system-ui)' }} data-tauri-drag-region>
        <div style={{ maxWidth: 440, padding: 28, borderRadius: 16, background: 'rgba(255,255,255,0.05)', boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.1)', textAlign: 'center' }}>
          <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 8 }}>Something went wrong</div>
          <div style={{ fontSize: 13, color: 'var(--text-2, #a3a3a3)', lineHeight: 1.5, marginBottom: 18 }}>
            Your notes are safe — they're saved on this device. Reloading usually fixes this.
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
            <button onClick={() => this.setState({ error: null })} style={btn(false)}>Try again</button>
            <button onClick={() => location.reload()} style={btn(true)}>Reload</button>
          </div>
          <pre style={{ marginTop: 16, fontSize: 11, color: 'var(--text-3, #6b6b6b)', whiteSpace: 'pre-wrap', textAlign: 'left', maxHeight: 120, overflow: 'auto' }}>{error.message}</pre>
        </div>
      </div>
    );
  }
}

function btn(primary: boolean): React.CSSProperties {
  return { padding: '8px 14px', borderRadius: 8, fontSize: 13, fontWeight: 500, cursor: 'pointer', border: 0,
    background: primary ? '#fff' : 'rgba(255,255,255,0.08)', color: primary ? '#0a0a0a' : '#f2f2f2' };
}
