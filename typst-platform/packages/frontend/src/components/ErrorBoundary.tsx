import React from 'react';
import { Button } from './Button.js';
import './ErrorBoundary.css';

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** What is behind the boundary, for the heading and the console. */
  label?: string;
  /** A change here clears a failure already shown, so the boundary works again for the next page. */
  resetKey?: unknown;
  /** Where "Back" goes; the browser's history when absent. */
  onBack?: () => void;
}

export interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Keeps a render error to the part of the app it happened in. Without a boundary React unmountes
 * the whole tree on the first throw — the page goes blank, and the only account of it is in the
 * console. With one, the page says what failed and offers the way back.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[${this.props.label ?? 'page'}] failed to render`, error, info.componentStack);
  }

  componentDidUpdate(prev: ErrorBoundaryProps): void {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const stack = (error.stack ?? '').split('\n').slice(0, 8).join('\n');
    return (
      <div className="typst-error-boundary" role="alert">
        <h2>{this.props.label ? `${this.props.label} failed to render` : 'This part of the app failed to render'}</h2>
        <p>Something went wrong while drawing this page. Nothing was changed on the server.</p>
        <pre className="typst-error-message">{error.message || String(error)}</pre>
        {stack && <pre className="typst-error-stack">{stack}</pre>}
        <div className="typst-error-actions">
          <Button variant="primary" onClick={() => window.location.reload()}>
            Reload
          </Button>
          {this.props.onBack && (
            <Button variant="secondary" onClick={this.props.onBack}>
              Back
            </Button>
          )}
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
