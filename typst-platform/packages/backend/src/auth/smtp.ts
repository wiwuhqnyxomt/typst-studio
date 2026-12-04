import fs from 'node:fs';
import nodemailer from 'nodemailer';
import { db } from './db.js';
import { renderEmailTemplate } from './email-templates.js';

export interface MailConfig {
  transport: string;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  hasPassword: boolean;
  from: string;
  _pass: string;
}

export interface MailPayload {
  from?: string;
  to: string;
  subject: string;
  text?: string;
  html?: string;
}

export interface SendMailOptions {
  link?: string | null;
  message?: string;
  title?: string;
  buttonText?: string;
  buttonUrl?: string | null;
  recipient?: string;
}

export interface SendMailResult {
  id?: number | bigint;
  status: 'sent' | 'logged' | 'failed';
  error: string | null;
  transport: string;
  link?: string | null;
}

/**
 * Get dynamic mail settings merged with environment defaults.
 * Cached until `saveMailConfig` changes them: the editor asks for this on every dashboard load.
 */
let mailConfigCache: MailConfig | null = null;

export function getMailConfig(): MailConfig {
  if (mailConfigCache) return mailConfigCache;
  const getSetting = (k: string, dflt = ''): string => {
    try {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | null;
      return row ? row.value : dflt;
    } catch {
      return dflt;
    }
  };

  const host = getSetting('smtp_host', process.env.SMTP_HOST || '');
  const port = Number(getSetting('smtp_port', process.env.SMTP_PORT || '587'));
  const secure = getSetting('smtp_secure', process.env.SMTP_SECURE || '') === '1' || port === 465;
  const user = getSetting('smtp_user', process.env.SMTP_USER || '');
  const pass = getSetting('smtp_pass', process.env.SMTP_PASS || '');
  const from = getSetting('smtp_from', process.env.SMTP_FROM || 'Typst <noreply@typst.local>');
  const transport = getSetting('mail_transport', process.env.MAIL_TRANSPORT
    || (pass.startsWith('xkeysib-') ? 'brevo-api' : (host ? 'smtp' : 'auto')));

  mailConfigCache = {
    transport,
    host,
    port,
    secure,
    user,
    hasPassword: Boolean(pass),
    from,
    _pass: pass,
  };
  return mailConfigCache;
}

/**
 * Update dynamic mail settings in SQLite.
 */
export function saveMailConfig(settings: {
  host?: string;
  port?: number | string;
  secure?: boolean;
  user?: string;
  pass?: string;
  from?: string;
  transport?: string;
}): void {
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  if (settings.host !== undefined) set.run('smtp_host', settings.host.trim());
  if (settings.port !== undefined) set.run('smtp_port', String(settings.port).trim());
  if (settings.secure !== undefined) set.run('smtp_secure', settings.secure ? '1' : '0');
  if (settings.user !== undefined) set.run('smtp_user', settings.user.trim());
  if (settings.pass !== undefined && settings.pass !== '') set.run('smtp_pass', settings.pass);
  if (settings.from !== undefined) set.run('smtp_from', settings.from.trim());
  if (settings.transport !== undefined) set.run('mail_transport', settings.transport.trim());
  mailConfigCache = null;
}

/**
 * SMTP sender backed by `nodemailer`.
 */
export async function sendViaSmtp(
  { host, port = 587, secure = false, user, pass, rejectUnauthorized = false }: {
    host: string;
    port?: number;
    secure?: boolean;
    user?: string;
    pass?: string;
    rejectUnauthorized?: boolean;
  },
  mail: MailPayload
): Promise<{ ok: boolean; transport: string; recipient: string }> {
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: user && pass ? { user, pass } : undefined,
    tls: { rejectUnauthorized },
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 20000,
  });
  await transporter.sendMail({
    from: mail.from || 'noreply@typst.local',
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
  });
  return { ok: true, transport: 'smtp', recipient: mail.to };
}

/**
 * Fallback via local sendmail binary, backed by `nodemailer`.
 */
export async function sendViaSendmail(
  mail: MailPayload,
  sendmailPath = '/usr/sbin/sendmail'
): Promise<{ ok: boolean; transport: string; recipient: string }> {
  if (!fs.existsSync(sendmailPath)) {
    throw new Error(`Sendmail binary not found at ${sendmailPath}`);
  }
  const recipient = (mail.to || '').match(/<([^>]+)>/)?.[1] || mail.to;
  const transporter = nodemailer.createTransport({
    sendmail: true,
    newline: 'unix',
    path: sendmailPath,
  });
  await transporter.sendMail({
    from: mail.from || 'noreply@typst.local',
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
  });
  return { ok: true, transport: 'sendmail', recipient };
}

/**
 * Brevo REST API sender (supports xkeysib- API keys seamlessly).
 */
export async function sendViaBrevoApi(apiKey: string, mail: MailPayload): Promise<{ ok: boolean; transport: string; messageId: any }> {
  const senderMatch = (mail.from || '').match(/^(?:(.*)<)?([^>]+)>?$/);
  let senderEmail = senderMatch ? senderMatch[2].trim() : (mail.from || 'noreply@typst.local');
  const senderName = senderMatch?.[1] ? senderMatch[1].trim() : 'Typst';
  if (senderEmail.includes('@typst.local')) {
    senderEmail = (mail.to || '').match(/<([^>]+)>/)?.[1] || mail.to || 'noreply@example.com';
  }

  const recipientMatch = (mail.to || '').match(/^(?:(.*)<)?([^>]+)>?$/);
  const recipientEmail = recipientMatch ? recipientMatch[2].trim() : mail.to;
  const recipientName = recipientMatch?.[1] ? recipientMatch[1].trim() : undefined;

  const payload = {
    sender: { name: senderName, email: senderEmail },
    to: [{ email: recipientEmail, name: recipientName }],
    subject: mail.subject,
    htmlContent: mail.html || `<pre>${mail.text || ''}</pre>`,
    textContent: mail.text || undefined,
  };

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey,
    },
    body: JSON.stringify(payload),
  });

  const json = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    throw new Error(`Brevo API error (${res.status}): ${json.message || JSON.stringify(json)}`);
  }
  return { ok: true, transport: 'brevo-api', messageId: json.messageId };
}

/**
 * Universal mail sender: sends via SMTP, sendmail, or logs, and stores to mail_log.
 */
export async function sendMail(to: string, subject: string, body: string, options: SendMailOptions = {}): Promise<SendMailResult> {
  const mailCfg = getMailConfig();
  const link = options.link || body.match(/https?:\/\/[^\s]+/)?.[0] || null;
  const from = mailCfg.from;

  const text = body;
  const isVerify = subject.toLowerCase().includes('confirm') || subject.toLowerCase().includes('verify');
  const isReset = subject.toLowerCase().includes('reset') || subject.toLowerCase().includes('password');
  const message = options.message || (link ? body.replace(link, '').trim() : body);
  const html = renderEmailTemplate({
    title: options.title || subject,
    message,
    buttonText: options.buttonText || (link ? (isVerify ? 'Confirm your email' : (isReset ? 'Reset Password' : 'Continue')) : ''),
    buttonUrl: options.buttonUrl || link,
    fallbackText: Boolean(link),
    recipient: options.recipient || (typeof to === 'string' ? to : ''),
  });

  const mail: MailPayload = {
    from,
    to,
    subject,
    text,
    html,
  };

  let transport = 'log';
  let status: 'sent' | 'logged' | 'failed' = 'sent';
  let errorMsg: string | null = null;

  try {
    if (mailCfg._pass?.startsWith('xkeysib-')) {
      transport = 'brevo-api';
      await sendViaBrevoApi(mailCfg._pass, mail);
      console.log(`[auth/mail] Delivered via Brevo API to ${to} (${subject})`);
    } else if (mailCfg.host) {
      transport = 'smtp';
      await sendViaSmtp({
        host: mailCfg.host,
        port: mailCfg.port,
        secure: mailCfg.secure,
        user: mailCfg.user,
        pass: mailCfg._pass,
      }, mail);
      console.log(`[auth/mail] Delivered via SMTP to ${to} (${subject})`);
    } else if (mailCfg.transport === 'sendmail' && fs.existsSync('/usr/sbin/sendmail') && !process.env.DEV_LOG_ONLY) {
      transport = 'sendmail';
      await sendViaSendmail(mail);
      console.log(`[auth/mail] Delivered via sendmail to ${to} (${subject})`);
    } else {
      transport = 'log';
      status = 'logged';
      console.log(`[auth/mail] Logged (no SMTP configured): to=${to} subject="${subject}" link=${link || 'none'}`);
    }
  } catch (err: any) {
    status = 'failed';
    errorMsg = err.message;
    console.error(`[auth/mail] Delivery failed to ${to}: ${err.message}`);
  }

  // Record into mail_log with retention cap
  try {
    const ins = db.prepare(`
      INSERT INTO mail_log (recipient, subject, body, link, status, error, transport, created)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const res = ins.run(to, subject, body, link, status, errorMsg, transport, Date.now());

    // Prune logs exceeding MAX_MAIL_LOGS to prevent unlimited database growth
    const MAX_MAIL_LOGS = 500;
    db.prepare(`
      DELETE FROM mail_log WHERE id NOT IN (
        SELECT id FROM mail_log ORDER BY id DESC LIMIT ?
      )
    `).run(MAX_MAIL_LOGS);

    return {
      id: res.lastInsertRowid,
      status,
      error: errorMsg,
      transport,
      link,
    };
  } catch (dbErr: any) {
    console.error(`[auth/mail] Failed to log mail: ${dbErr.message}`);
    return { status, error: errorMsg, transport, link };
  }
}
