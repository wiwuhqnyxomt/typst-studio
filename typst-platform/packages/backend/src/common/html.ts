/**
 * Shared HTML escaping and server-rendered page shell helpers.
 */
export function escHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char] || char));
}

export interface PageShellOptions {
  title: string;
  body: string;
  bodyClass?: string;
  headExtra?: string;
}

/** Standard HTML5 shell wired to the shared design system and theme bootstrap. */
export function renderPageShell({ title, body, bodyClass = '', headExtra = '' }: PageShellOptions): string {
  const cls = bodyClass ? ` class="${escHtml(bodyClass)}"` : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escHtml(title)} – Typst</title>
  <link rel="stylesheet" href="/assets/typst-app.css">
  <script src="/assets/theme-init.js"></script>${headExtra ? `\n  ${headExtra}` : ''}
</head>
<body${cls}>
${body}
</body>
</html>`;
}

/** Centered card page using shared `.typst-card-page` / `.typst-card` classes. */
export function renderCardPage({
  title,
  body,
  centered = false,
  headExtra = '',
}: {
  title: string;
  body: string;
  centered?: boolean;
  headExtra?: string;
}): string {
  return renderPageShell({
    title,
    bodyClass: 'typst-card-page',
    headExtra,
    body: `<div class="typst-card${centered ? ' typst-card--centered' : ''}">${body}</div>`,
  });
}
