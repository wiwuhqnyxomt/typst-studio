import type React from 'react';
import { useState } from 'react';
import { Button } from '../components/Button.js';
import { Input } from '../components/Input.js';
import './SignIn.css';

export interface SignInProps {
  onSignIn: (email: string, password: string, code?: string) => Promise<void>;
  onOAuthGitHub?: () => void;
  onForgotPassword?: () => void;
  onSignUp?: () => void;
}

/** Thrown by onSignIn when the account requires a TOTP code. */
export class MfaRequiredError extends Error {
  constructor() {
    super('Enter the verification code from your authenticator app.');
    this.name = 'MfaRequiredError';
  }
}

export const SignIn: React.FC<SignInProps> = ({
  onSignIn,
  onOAuthGitHub,
  onForgotPassword,
  onSignUp,
}) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await onSignIn(email, password, mfaRequired ? code : undefined);
    } catch (err: any) {
      if (err?.name === 'MfaRequiredError') {
        setMfaRequired(true);
        setError(err.message);
      } else {
        setError(err.message || 'Invalid credentials.');
      }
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
          <h1 className="signin-title">{mfaRequired ? 'Two-factor code' : 'Sign in to Typst'}</h1>
          <p className="signin-subtitle">
            {mfaRequired
              ? 'Enter the 6-digit code from your authenticator app.'
              : 'Enter your email and password to access your documents.'}
          </p>

          {error ? <div className="signin-error-box" role="alert">{error}</div> : null}

          <form onSubmit={handleSubmit}>
            {!mfaRequired && (
              <>
                <Input
                  floating
                  label="Email address"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
                <Input
                  floating
                  label="Password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </>
            )}
            {mfaRequired && (
              <Input
                floating
                label="Two-factor code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
                autoFocus
              />
            )}

            <div className="signin-forgot-row">
              <button
                type="button"
                className="signin-link"
                onClick={onForgotPassword}
              >
                Forgot password?
              </button>
            </div>

            <Button
              variant="primary"
              size="lg"
              type="submit"
              loading={loading}
              style={{ width: '100%', marginTop: 8 }}
            >
              Sign In
            </Button>
          </form>

          {onOAuthGitHub ? (
            <div className="signin-oauth-section">
              <div className="signin-divider">
                <span>or continue with</span>
              </div>
              <Button
                variant="secondary"
                size="md"
                onClick={onOAuthGitHub}
                style={{ width: '100%' }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                  <path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"/>
                </svg>
                GitHub
              </Button>
            </div>
          ) : null}

          {onSignUp ? (
            <div className="signin-footer">
              <span>Don't have an account? </span>
              <button type="button" className="signin-link" onClick={onSignUp}>
                Sign up
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};

