import type React from 'react';
import { useState } from 'react';
import { Button } from '../components/Button.js';
import { Input } from '../components/Input.js';
import './SignIn.css';

export interface ResetPasswordProps {
  onBack: () => void;
}

/** The reset step a mailed link lands on: choose a new password for `?token=…`. */
export const ResetPassword: React.FC<ResetPasswordProps> = ({ onBack }) => {
  const token = new URLSearchParams(window.location.search).get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!token) {
      setError('This reset link is missing its token.');
      return;
    }
    if (password !== confirm) {
      setError('The passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/password/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || 'Could not reset the password.');
      setDone(true);
      setTimeout(() => {
        window.location.href = '/signin?password_reset=1';
      }, 900);
    } catch (err: any) {
      setError(err.message || 'Could not reset the password.');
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
          <h1 className="signin-title">{done ? 'Password updated' : 'Choose a new password'}</h1>
          <p className="signin-subtitle">
            {done ? 'Redirecting to sign in…' : 'Your reset link can only be used once.'}
          </p>

          {error ? <div className="signin-error-box" role="alert">{error}</div> : null}

          {done ? null : (
            <form onSubmit={handleSubmit}>
              <Input
                floating
                label="New password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                required
                autoFocus
              />
              <Input
                floating
                label="Confirm password"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
                required
              />

              <Button
                variant="primary"
                size="lg"
                type="submit"
                loading={loading}
                style={{ width: '100%', marginTop: 8 }}
              >
                Set password
              </Button>
            </form>
          )}

          <div className="signin-footer">
            <button type="button" className="signin-link" onClick={onBack}>
              Back to sign in
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};