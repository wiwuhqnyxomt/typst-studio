import type React from 'react';
import { useState } from 'react';
import { Button } from '../components/Button.js';
import { Input } from '../components/Input.js';
import './SignIn.css';

export interface SignUpProps {
  /** Called with the freshly created account once the server answers. */
  onSignedUp: (user: { id: string; name: string; email: string; is_admin: boolean }) => void;
  onBack: () => void;
}

/** Create-account page: the form behind the sign-in page's "Sign up" link. */
export const SignUp: React.FC<SignUpProps> = ({ onSignedUp, onBack }) => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError('The passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, name: name.trim() || undefined }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || 'Could not create the account.');
      const u = json?.user ?? {};
      onSignedUp({
        id: u.id ?? '',
        name: u.name ?? (name.trim() || email),
        email: u.email?.[0]?.address ?? u.email ?? email,
        is_admin: Boolean(u.is_admin),
      });
    } catch (err: any) {
      setError(err.message || 'Could not create the account.');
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
          <h1 className="signin-title">Create your account</h1>
          <p className="signin-subtitle">Sign up for Typst to start writing.</p>

          {error ? <div className="signin-error-box" role="alert">{error}</div> : null}

          <form onSubmit={handleSubmit}>
            <Input
              floating
              label="Name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
            />
            <Input
              floating
              label="Email address"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
            />
            <Input
              floating
              label="Password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              helper="At least 8 characters"
              required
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
              Create account
            </Button>
          </form>

          <div className="signin-footer">
            <span>Already have an account? </span>
            <button type="button" className="signin-link" onClick={onBack}>
              Sign in
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};