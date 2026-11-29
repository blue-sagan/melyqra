import { Component, type ErrorInfo, type ReactNode } from 'react'
import { reportError } from './telemetry'

// Catches render errors so a crash shows a recovery screen instead of a blank
// page, and reports the error to first-party error tracking.
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const stack = `${error.stack ?? ''}\n--- component stack ---${info.componentStack ?? ''}`
    reportError('react', Object.assign(new Error(error.message), { name: error.name, stack }))
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <div className="setup-screen" role="alert">
      <div className="setup-card">
        <p className="eyebrow">SOMETHING WENT WRONG</p>
        <h1>This page hit an error</h1>
        <p>We’ve been notified automatically. Reloading usually fixes it. Your payments and data are safe: they live on our servers, not in this page.</p>
        <div className="auth-actions">
          <button type="button" onClick={() => window.location.reload()}>Reload the page</button>
          <a href="/support">Get help</a>
        </div>
      </div>
    </div>
  }
}
