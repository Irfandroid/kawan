import { Component, type ErrorInfo, type ReactNode } from 'react'

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[renderer] crashed', error, info.componentStack)
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className="crash">
        <h1>Something broke in the interface</h1>
        <p className="muted">Your chats are intact on disk. Reload to continue.</p>
        <pre>{this.state.error.message}</pre>
        <button className="primary-btn" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    )
  }
}
