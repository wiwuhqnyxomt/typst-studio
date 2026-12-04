/**
 * Shared, email-client-safe HTML templates used by the Typst mailer.
 * Strongly-typed TypeScript implementation.
 */
export function escapeEmailHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char] || char));
}

export interface RenderEmailTemplateOptions {
  title: string;
  message: string;
  buttonText?: string;
  buttonUrl?: string;
  fallbackText?: boolean;
  recipient?: string;
}

/** Render the branded confirmation, invitation, and account email layout. */
export function renderEmailTemplate({
  title, message, buttonText, buttonUrl, fallbackText = true, recipient = '',
}: RenderEmailTemplateOptions): string {
  const safeTitle = escapeEmailHtml(title);
  const safeMessage = escapeEmailHtml(message).replace(/\r\n|\r|\n/g, '<br>');
  const safeButtonText = escapeEmailHtml(buttonText);
  const safeButtonUrl = escapeEmailHtml(buttonUrl);
  const safeRecipient = escapeEmailHtml(recipient);
  // Email clients cannot reliably load the app stylesheet or resolve CSS variables.
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="x-ua-compatible" content="ie=edge">
  <title>${safeTitle}</title>
  <style>
    body { margin:0 !important; padding:0 !important; background:#f3f1ea; color:#26231c; font-family:Arial,Helvetica,sans-serif; }
    table { border-collapse:collapse; }
    a { color:#2f6b4f; }
    @media screen and (max-width:480px) {
      .email-shell { padding:24px 12px !important; }
      .email-card { width:100% !important; }
      .email-content { padding:28px 22px !important; }
      .email-title { font-size:24px !important; }
      .email-button { display:block !important; }
    }
  </style>
</head>
<body>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#f3f1ea">
    <tr><td class="email-shell" align="center" style="padding:36px 16px">
      <table class="email-card" role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px">
        <tr><td align="center" style="padding:0 0 28px">
          <div style="font-size:27px;line-height:1;font-weight:700;letter-spacing:-1.2px;color:#26231c">typst</div>
        </td></tr>
        <tr><td class="email-content" bgcolor="#fbfaf6" style="padding:28px 38px 34px;border:1px solid #d8d3c6;border-radius:8px;background:#fbfaf6;text-align:center">
          <h1 class="email-title" style="margin:0 0 22px;font-size:28px;line-height:1.25;font-weight:700;color:#26231c">${safeTitle}</h1>
          <p style="margin:0 0 26px;font-size:16px;line-height:1.6;color:#6f6a5e">${safeMessage}</p>
          ${buttonText && buttonUrl ? `<table role="presentation" align="center" cellspacing="0" cellpadding="0" border="0"><tr><td align="center" bgcolor="#2f6b4f" style="border-radius:4px"><a class="email-button" href="${safeButtonUrl}" target="_blank" style="display:inline-block;padding:13px 36px;border:1px solid #2f6b4f;border-radius:4px;background:#2f6b4f;color:#ffffff;font-size:16px;line-height:20px;font-weight:700;text-decoration:none">${safeButtonText}</a></td></tr></table>` : ''}
          ${fallbackText && buttonUrl ? `<p style="margin:28px 0 0;font-size:14px;line-height:1.6;color:#6f6a5e">If the button doesn’t work, copy and paste this link into your browser:<br><a href="${safeButtonUrl}" style="color:#2f6b4f;word-break:break-all">${safeButtonUrl}</a></p>` : ''}
          ${safeRecipient ? `<p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#6f6a5e">This email has been sent to ${safeRecipient}.</p>` : ''}
        </td></tr>
        <tr><td align="center" style="padding:20px 18px;color:#6f6a5e;text-align:center">
          <p style="margin:0;font-size:12px;line-height:1.5">You received this transactional email from your Typst instance.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}
