/**
 * HTML rendering templates for interstitial pages, error pages, and access denial.
 */
import { escHtml } from '../common/html.js';
import { railForPage } from '../rail-template.js';
export { escHtml };

export interface InterstitialHtmlOptions {
  title: string;
  body: string;
  backUrl?: string;
}

export function renderInterstitialHtml({ title, body, backUrl = '/' }: InterstitialHtmlOptions): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(title)} – Typst</title>
<link rel="stylesheet" href="/assets/typst-app.css">
<script>
  try {
    const s = JSON.parse(localStorage.getItem('global-settings') || 'null');
    document.documentElement.setAttribute('data-theme', s?.theme || 'light');
  } catch { document.documentElement.setAttribute('data-theme', 'light'); }
</script>
<style>
  body.interstitial-body {
    margin: 0;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg-surface, #f9fafb);
    color: var(--text-color, #111827);
    min-height: 100vh;
    display: flex;
    flex-direction: column;
  }
  [data-theme="dark"] body.interstitial-body {
    background: #0f1012;
    color: #f3f4f6;
  }
  .interstitial-header {
    height: 56px;
    padding: 0 24px;
    display: flex;
    align-items: center;
    border-bottom: 1px solid var(--border-color, #e5e7eb);
    background: var(--bg-card, #ffffff);
  }
  [data-theme="dark"] .interstitial-header {
    background: #18191c;
    border-color: #27282d;
  }
  .interstitial-content {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px 16px;
  }
  .interstitial-card {
    width: 100%;
    max-width: 460px;
    background: var(--bg-card, #ffffff);
    border: 1px solid var(--border-color, #e5e7eb);
    border-radius: 12px;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.05);
    padding: 32px;
    box-sizing: border-box;
  }
  [data-theme="dark"] .interstitial-card {
    background: #18191c;
    border-color: #2e3035;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
  }
  .interstitial-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    margin-bottom: 16px;
  }
  .icon-mismatch { background: #fef3c7; color: #b45309; }
  [data-theme="dark"] .icon-mismatch { background: rgba(180, 83, 9, 0.2); color: #fbbf24; }
  .icon-invite { background: #e0f2fe; color: #0369a1; }
  [data-theme="dark"] .icon-invite { background: rgba(3, 105, 161, 0.2); color: #38bdf8; }
  .icon-denied { background: #fee2e2; color: #b91c1c; }
  [data-theme="dark"] .icon-denied { background: rgba(185, 28, 28, 0.2); color: #f87171; }
  .action-btn {
    display: block;
    width: 100%;
    padding: 10px 16px;
    font-size: 14px;
    font-weight: 500;
    text-align: center;
    border-radius: 6px;
    text-decoration: none;
    cursor: pointer;
    box-sizing: border-box;
    transition: all 0.15s ease;
  }
  .btn-primary {
    background: #239dad;
    color: #ffffff !important;
    border: 1px solid #239dad;
  }
  .btn-primary:hover {
    background: #1e8794;
    border-color: #1e8794;
  }
  .btn-secondary {
    background: transparent;
    color: inherit !important;
    border: 1px solid var(--border-color, #d1d5db);
    margin-top: 10px;
  }
  .btn-secondary:hover {
    background: rgba(0, 0, 0, 0.04);
  }
  [data-theme="dark"] .btn-secondary {
    border-color: #3f4248;
  }
  [data-theme="dark"] .btn-secondary:hover {
    background: rgba(255, 255, 255, 0.05);
  }
  .info-box {
    padding: 12px 14px;
    border-radius: 8px;
    margin: 16px 0;
    font-size: 13px;
    line-height: 1.5;
  }
  .info-box.warning {
    background: #fffbeb;
    border: 1px solid #fde68a;
    color: #92400e;
  }
  [data-theme="dark"] .info-box.warning {
    background: rgba(245, 158, 11, 0.1);
    border-color: rgba(245, 158, 11, 0.3);
    color: #fcd34d;
  }
  .info-box.neutral {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    color: #334155;
  }
  [data-theme="dark"] .info-box.neutral {
    background: #202226;
    border-color: #32353b;
    color: #cbd5e1;
  }
  .badge {
    display: inline-block;
    padding: 2px 7px;
    font-size: 11px;
    font-weight: 600;
    border-radius: 4px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .badge-team { background: #dbeafe; color: #1e40af; }
  .badge-project { background: #e0e7ff; color: #4338ca; }
</style>
</head>
<body class="interstitial-body">
  <div class="interstitial-header">
    <a href="${escHtml(backUrl)}" style="display:flex;align-items:center;gap:8px;text-decoration:none;color:inherit;font-weight:600;font-size:15px;">
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="1.5" y="1.5" width="21" height="21" rx="4" fill="#2f6b4f"/>
        <path d="M7 7h10M12 7v10" stroke="#f7f5ef" stroke-width="2.2" stroke-linecap="round"/>
      </svg>
      <span>Typst</span>
    </a>
  </div>
  <div class="interstitial-content">
    <div class="interstitial-card">
      ${body}
    </div>
  </div>
</body>
</html>`;
}

export interface AccessDeniedHtmlOptions {
  resourceType: string;
  resourceName: string;
  currentUser: { email?: string | null; name?: string | null };
  pendingEmail?: string | null;
  targetUrl: string;
}

export function renderAccessDeniedHtml({
  resourceType,
  resourceName,
  currentUser,
  pendingEmail,
  targetUrl,
}: AccessDeniedHtmlOptions): string {
  const switchUrl = pendingEmail
    ? `/v1/auth/switch-account?email=${encodeURIComponent(pendingEmail)}&next=${encodeURIComponent(targetUrl)}`
    : `/v1/auth/switch-account?next=${encodeURIComponent(targetUrl)}`;
  return renderInterstitialHtml({
    title: 'Access Denied',
    body: `
      <div class="interstitial-icon icon-denied">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="10"></circle>
          <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line>
        </svg>
      </div>
      <h1 style="font-size:20px;font-weight:600;margin:0 0 8px 0;">Access Denied</h1>
      <p style="margin:0;font-size:14px;opacity:0.85;line-height:1.5;">
        You don't have permission to access this ${escHtml(resourceType.toLowerCase())}.
      </p>

      <div class="info-box neutral">
        <div style="font-size:15px;font-weight:600;margin-bottom:4px;">${escHtml(resourceName)}</div>
        <div style="font-size:12px;opacity:0.8;">Signed in as <strong>${escHtml(currentUser.email || currentUser.name || '')}</strong></div>
      </div>

      ${pendingEmail ? `
        <div class="info-box warning">
          <div style="font-size:12px;line-height:1.4;">
            There is a pending invitation for <strong>${escHtml(pendingEmail)}</strong>. If that belongs to you, switch accounts to gain access:
          </div>
        </div>
      ` : ''}

      <div style="margin-top:24px;">
        <a href="${switchUrl}" class="action-btn btn-primary">
          ${pendingEmail ? `Switch to ${escHtml(pendingEmail)}` : 'Switch Account'}
        </a>
        <a href="/" class="action-btn btn-secondary">
          Go to Dashboard
        </a>
      </div>
    `,
  });
}

export interface ErrorPageOptions {
  status?: number;
  title?: string;
  subtitle?: string;
  message?: string;
  path?: string;
  user?: any;
}

export function renderErrorPage({
  status = 404,
  title = 'Page not found',
  subtitle = '',
  message = '',
  path = '',
  user = null,
}: ErrorPageOptions): string {
  const is403 = status === 403;
  const statusBadge = is403 ? '403 Forbidden' : '404 Not Found';
  const badgeClass = is403 ? 'status-403' : 'status-404';
  const iconSvg = is403
    ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>`
    : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escHtml(title)} – Typst</title>
  <link rel="stylesheet" href="/assets/typst-app.css">
  <script src="/assets/theme-init.js"></script>
  <style>
    :root {
      --sheet-bg: var(--layer-1);
      --text-main: var(--text-primary);
      --text-muted: var(--text-secondary);
      --border-subtle: var(--border-secondary);
      --primary: var(--action-primary);
      --primary-hover: var(--action-primary-hover);
      --secondary: var(--layer-2);
      --secondary-hover: var(--layer-3);
    }
    html, body {
      height: 100%;
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }
    body {
      background: var(--layer-2);
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen, sans-serif;
      font-size: 13.5px;
      color: var(--text-main);
      -webkit-font-smoothing: antialiased;
    }
    #app {
      display: grid;
      grid-template: "sidebar sheet" 1fr / 64px minmax(0, 1fr);
      min-height: 100dvh;
    }
    .typst-editor-sidebar-rail { grid-area: sidebar; }
    #sheet {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 40px 32px;
      background: var(--sheet-bg);
      border-radius: 8px 0 0;
      box-shadow: 0 4px 20px rgba(89, 85, 101, 0.2);
      min-height: 100dvh;
    }
    .error-card {
      max-width: 520px;
      width: 100%;
      text-align: center;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 9999px;
      font-size: 11.5px;
      font-weight: 600;
      letter-spacing: 0.02em;
      margin-bottom: 18px;
    }
    .status-pill svg { display: block; }
    .status-404 { background: #f1f2f6; color: #4b4a55; border: 1px solid #d9dae1; }
    .status-403 { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
    .error-card h1 {
      margin: 0 0 10px;
      font-size: 26px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-main);
    }
    .error-card .subtitle {
      margin: 0 0 12px;
      font-size: 14.5px;
      font-weight: 500;
      color: var(--text-main);
    }
    .error-card .message {
      margin: 0 0 24px;
      font-size: 13px;
      line-height: 1.55;
      color: var(--text-muted);
    }
    .context-box {
      margin: 0 auto 24px;
      padding: 12px 14px;
      background: var(--layer-2);
      border: 1px solid var(--border-subtle);
      border-radius: 6px;
      text-align: left;
      font-size: 12px;
      line-height: 1.5;
      color: var(--text-muted);
      word-break: break-all;
    }
    .context-box strong { color: var(--text-main); font-weight: 600; }
    .actions {
      display: flex;
      justify-content: center;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 8px 16px;
      border-radius: 6px;
      font-size: 13px;
      font-weight: 500;
      text-decoration: none;
      cursor: pointer;
      border: 1px solid transparent;
      transition: background-color 0.15s ease, border-color 0.15s ease;
    }
    .btn-primary { background: var(--primary); color: #fff; }
    .btn-primary:hover { background: var(--primary-hover); }
    .btn-outline {
      background: transparent;
      border-color: var(--border-secondary);
      color: var(--text-main);
    }
    .btn-outline:hover { background: var(--secondary); }
    .user-pill {
      margin-top: 32px;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--text-muted);
      padding: 4px 12px;
      border-radius: 9999px;
      background: var(--layer-2);
    }
    .user-pill strong { color: var(--text-main); font-weight: 500; }
  </style>
</head>
<body>
  <div id="app">
    ${railForPage('error')}
    <div id="sheet">
      <div class="error-card">
        <div class="status-pill ${badgeClass}">
          ${iconSvg}
          <span>${statusBadge}</span>
        </div>
        <h1>${escHtml(title)}</h1>
        ${subtitle ? `<div class="subtitle">${escHtml(subtitle)}</div>` : ''}
        ${message ? `<div class="message">${escHtml(message)}</div>` : ''}
        ${path ? `<div class="context-box"><strong>Requested URL:</strong> ${escHtml(path)}</div>` : ''}
        <div class="actions">
          <a class="btn btn-primary" href="/">Return to Dashboard</a>
          ${user ? `<a class="btn btn-outline" href="/signin?next=${encodeURIComponent(path || '/')}">Switch Account</a>` : `<a class="btn btn-outline" href="/signin">Sign In</a>`}
        </div>
        ${user ? `<div class="user-pill">Signed in as <strong>${escHtml(user.email || user.name || 'Anonymous')}</strong></div>` : ''}
      </div>
    </div>
  </div>
</body>
</html>`;
}

export interface OAuthConsentOptions {
  service: string;
  isConnected: boolean;
  oauthConfigured: boolean;
  conn?: any;
  errorMsg?: string | null;
}

export function renderOAuthConsentPage({
  service: svc,
  isConnected,
  oauthConfigured,
  conn,
  errorMsg = null,
}: OAuthConsentOptions): string {
  const service = String(svc).toUpperCase();
  const names: Record<string, string> = { ZOTERO: 'Zotero', MENDELEY: 'Mendeley', GITHUB: 'GitHub', GITLAB: 'GitLab' };
  const name = names[service] ?? service;

  const icons: Record<string, string> = {
    GITHUB: `<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2A10 10 0 0 0 2 12c0 4.42 2.87 8.17 6.84 9.5.5.08.66-.23.66-.5v-1.69c-2.77.6-3.36-1.34-3.36-1.34-.46-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.87 1.52 2.34 1.07 2.91.83.1-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.92 0-1.11.38-2 1.03-2.71-.1-.25-.45-1.29.1-2.64 0 0 .84-.27 2.75 1.02.79-.22 1.65-.33 2.5-.33.85 0 1.71.11 2.5.33 1.91-1.29 2.75-1.02 2.75-1.02.55 1.35.2 2.39.1 2.64.65.71 1.03 1.6 1.03 2.71 0 3.82-2.34 4.66-4.57 4.91.36.31.69.92.69 1.85V21c0 .27.16.59.67.5C19.14 20.16 22 16.42 22 12A10 10 0 0 0 12 2z"/></svg>`,
    GITLAB: `<svg width="26" height="26" viewBox="0 0 24 24" fill="#fc6d26"><path d="m23.6 9.6-1.2-3.7a1 1 0 0 0-1.8-.1l-1.9 5.8H5.3L3.4 5.8a1 1 0 0 0-1.8.1L.4 9.6a1 1 0 0 0 .3 1.1l11 8.2a1 1 0 0 0 1.2 0l11-8.2a1 1 0 0 0 .3-1.1z"/></svg>`,
    ZOTERO: `<svg width="26" height="26" viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#cc292b"/><path d="M6 6h12v3l-7 9h7v3H6v-3l7-9H6V6z" fill="#fff"/></svg>`,
    MENDELEY: `<svg width="26" height="26" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#990000"/><path d="M12 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zm-6 13a6 6 0 0 1 12 0H6z" fill="#fff"/></svg>`,
  };
  const icon = icons[service] || '';

  let inputsHtml = '';
  let helperLinkHtml = '';

  if (service === 'GITHUB') {
    inputsHtml = `
    <label class="field">
      <span>GitHub Personal Access Token</span>
      <input type="password" name="token" id="token" placeholder="ghp_... or github_pat_..." autocomplete="off">
    </label>
    <div class="hint">Requires <code>repo</code> and <code>read:user</code> scopes.</div>`;
    helperLinkHtml = `<a href="https://github.com/settings/tokens/new?scopes=repo,read:user,user:email&description=Typst+Editor" target="_blank" class="helper-btn">Generate Token on GitHub.com ↗</a>`;
  } else if (service === 'GITLAB') {
    inputsHtml = `
    <label class="field">
      <span>GitLab Instance URL</span>
      <input type="url" name="host" id="host" value="https://gitlab.com">
    </label>
    <label class="field" style="margin-top:10px">
      <span>GitLab Personal Access Token</span>
      <input type="password" name="token" id="token" placeholder="glpat-..." autocomplete="off">
    </label>
    <div class="hint">Requires <code>api</code> or <code>write_repository</code> + <code>read_user</code> scopes.</div>`;
    helperLinkHtml = `<a href="https://gitlab.com/-/user_settings/personal_access_tokens" target="_blank" class="helper-btn">Generate Token on GitLab.com ↗</a>`;
  } else if (service === 'ZOTERO') {
    inputsHtml = `
    <label class="field">
      <span>Zotero User ID (Numeric)</span>
      <input type="text" name="userId" id="userId" placeholder="e.g. 1234567" autocomplete="off">
    </label>
    <label class="field" style="margin-top:10px">
      <span>Zotero API Key</span>
      <input type="password" name="token" id="token" placeholder="24-character alphanumeric key" autocomplete="off">
    </label>
    <div class="hint">Your numeric User ID is shown at the top of the Zotero API Keys page.</div>`;
    helperLinkHtml = `<a href="https://www.zotero.org/settings/keys/new" target="_blank" class="helper-btn">Generate API Key on Zotero.org ↗</a>`;
  } else if (service === 'MENDELEY') {
    inputsHtml = `
    <label class="field">
      <span>Mendeley Access Token</span>
      <input type="password" name="token" id="token" placeholder="Bearer token" autocomplete="off">
    </label>
    <div class="hint">Bearer access token with document read access.</div>`;
    helperLinkHtml = `<a href="https://dev.mendeley.com" target="_blank" class="helper-btn">Mendeley Developer Portal ↗</a>`;
  }

  return `<!doctype html><html><head><meta charset="utf-8"><title>Connect ${name} – Typst</title>
<style>
 :root{color-scheme:light dark}
 body{font-family:Inter,system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#eff0f3;color:#19181f;padding:16px;box-sizing:border-box}
 @media(prefers-color-scheme:dark){
   body{background:#131217;color:#f0f1f5}
   .card{background:#1e1d24!important;box-shadow:0 8px 24px rgba(0,0,0,0.5)!important;border-color:#2e2c38!important}
   input{background:#131217!important;color:#f0f1f5!important;border-color:#383644!important}
   .connected-banner{background:#14291e!important;border-color:#1e462f!important;color:#7ee787!important}
   .alert.error{background:#321417!important;border-color:#5c1d24!important;color:#ff7b72!important}
   .helper-btn{background:#2a2833!important;color:#8ab4f8!important;border-color:#383644!important}
   .btn.secondary{background:#2a2833!important;color:#f0f1f5!important}
 }
 .card{background:#fff;border-radius:12px;box-shadow:0 8px 24px #59556526;border:1px solid #e1e3ea;padding:28px;width:100%;max-width:440px;box-sizing:border-box}
 .header{display:flex;align-items:center;gap:12px;margin-bottom:14px}
 .header h1{font-size:19px;margin:0;font-weight:700}
 p.desc{font-size:13.5px;line-height:1.45;color:#615f6e;margin:0 0 16px}
 .alert.error{background:#fde8e8;border:1px solid #f8b4b4;color:#9b1c1c;padding:10px 14px;border-radius:8px;font-size:13px;line-height:1.4;margin-bottom:16px}
 .connected-banner{display:flex;align-items:center;justify-content:space-between;background:#def7ec;border:1px solid #bcf0da;color:#03543f;padding:10px 14px;border-radius:8px;font-size:13px;margin-bottom:16px}
 label.field{display:block;text-align:left;font-size:12.5px;font-weight:600;color:#4a4855}
 label.field span{display:block;margin-bottom:5px}
 input{width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid #ced2dc;border-radius:6px;font-size:13.5px;font-family:inherit}
 input:focus{outline:none;border-color:#1362f2;box-shadow:0 0 0 3px rgba(19,98,242,0.15)}
 .hint{font-size:11.5px;color:#757382;margin-top:5px}
 .hint code{background:rgba(0,0,0,0.06);padding:1px 4px;border-radius:3px}
 .helper-wrap{margin:12px 0 18px;display:flex;align-items:center;justify-content:space-between}
 .helper-btn{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:#1362f2;text-decoration:none;font-weight:600;padding:4px 8px;border-radius:6px;background:#f0f4ff;border:1px solid #d0e0fc}
 .actions{display:flex;flex-direction:column;gap:10px;margin-top:20px}
 button,a.btn{display:inline-block;border:0;border-radius:8px;padding:10px 18px;font-size:13.5px;font-weight:600;cursor:pointer;text-decoration:none;text-align:center}
 .primary{background:#1362f2;color:#fff}
 .primary:hover{background:#0e4ec8}
 .btn.secondary{background:#f0f1f4;color:#333;font-size:12.5px;padding:8px 14px}
 .btn.oauth{background:#24292f;color:#fff}
 .btn.disconnect{background:#e02424;color:#fff;padding:4px 10px;font-size:12px;border-radius:6px}
 .cancel{color:#615f6e;font-size:12.5px;text-align:center;margin-top:4px}
</style></head><body>
<div class="card">
  <div class="header">
    ${icon}
    <h1>Connect ${name}</h1>
  </div>
  <p class="desc">Link your real ${name} account to sync citations and repository documents directly.</p>

  ${errorMsg ? `<div class="alert error">⚠️ ${escHtml(errorMsg)}</div>` : ''}

  ${isConnected && conn ? `
    <div class="connected-banner">
      <div>✓ Connected as <strong>${escHtml(conn.username || conn.provider_user_id)}</strong></div>
      <form method="post" action="/oauth/callback" style="margin:0">
        <input type="hidden" name="service" value="${svc}">
        <input type="hidden" name="mode" value="disconnect">
        <button type="submit" class="btn disconnect">Disconnect</button>
      </form>
    </div>
  ` : ''}

  <form method="post" action="/oauth/callback">
    <input type="hidden" name="service" value="${svc}">
    ${inputsHtml}
    <div class="helper-wrap">
      ${helperLinkHtml}
    </div>

    <div class="actions">
      <button class="primary" type="submit" name="mode" value="token">Verify & Connect Live Account</button>
      ${oauthConfigured ? `<a class="btn oauth" href="/oauth/start?service=${svc}">Authorize via ${name} OAuth 2.0</a>` : ''}
      <button class="btn secondary" type="submit" name="mode" value="simulated">Connect Simulated Account (Offline / Testing)</button>
      <a class="cancel" href="javascript:window.close()">Cancel</a>
    </div>
  </form>
</div>
</body></html>`;
}
