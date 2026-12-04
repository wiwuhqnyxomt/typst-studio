import type React from 'react';
import { useState } from 'react';
import { Button } from '../components/Button.js';
import { Input } from '../components/Input.js';
import './SignIn.css';

export interface ForgotPasswordProps {
  onBack: () => void;
}

/** The first forgotten-password step: enter the account's email, a reset link is mailed out. */
export const ForgotPassword: React.FC<ForgotPasswordProps> = ({ onBack }) => {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/password/forgot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || 'Could not send the reset link.');
      // The server answers the same whether or not the address exists, so it cannot be probed.
      setSent(true);
    } catch (err: any) {
      setError(err.message || 'Could not send the reset link.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="typst-signin-page">
      <div className="signin-container">
        <div className="signin-logo">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none">
            <rect width="24" height="24" rx="4" fill="var(--action-primary)"/>
            <path d="M7 7h10v2.5H13.25V17H10.75V9.5H7V7z" fill="#ffffff"/>
          </svg>
        </div>

        <div className="signin-card">
          <h1 className="signin-title">Reset your password</h1>
          <p className="signin-subtitle">
            {sent
              ? 'If an account exists, a reset link is on its way.'
              : 'Enter the email of your account and we will send a reset link.'}
          </p>

          {error ? <div className="signin-error-box" role="alert">{error}</div> : null}

          {sent ? (
            <div className="signin-footer" style={{ marginTop: 0 }}>
              <span>Didn't get it? Check your spam folder, then </span>
              <button type="button" className="signin-link" onClick={() => setSent(false)}>
                try again
              </button>
              <span> or </span>
              <button type="button" className="signin-link" onClick={onBack}>
                sign in
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit}>
              <Input
                floating
                label="Email address"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
                autoFocus
              />

              <Button
                variant="primary"
                size="lg"
                type="submit"
                loading={loading}
                style={{ width: '100%', marginTop: 8 }}
              >
                Send reset link
              </Button>
            </form>
          )}

          {!sent && (
            <div className="signin-footer">
              <button type="button" className="signin-link" onClick={onBack}>
                Back to sign in
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};