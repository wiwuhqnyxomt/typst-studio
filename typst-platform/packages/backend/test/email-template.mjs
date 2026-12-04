import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { renderEmailTemplate } from '../dist/auth/email-templates.js';

test('email layout escapes content and preserves message lines and action link', () => {
  const html = renderEmailTemplate({
    title: 'Confirm <account>',
    message: 'Hello & welcome\nOpen your account.',
    buttonText: 'Open "account"',
    buttonUrl: 'https://example.invalid/confirm?a=1&b=2',
    recipient: 'user@example.invalid',
  });
  assert.match(html, /Confirm &lt;account&gt;/);
  assert.match(html, /Hello &amp; welcome<br>Open your account\./);
  assert.match(html, /href="https:\/\/example\.invalid\/confirm\?a=1&amp;b=2"/);
  assert.match(html, /Open &quot;account&quot;/);
  assert.match(html, /user@example\.invalid/);
  assert.match(html, /#2f6b4f/);
});

test('email layout omits the action and fallback when no link is supplied', () => {
  const html = renderEmailTemplate({ title: 'Notice', message: 'No action needed.' });
  assert.doesNotMatch(html, /class="email-button"/);
  assert.doesNotMatch(html, /copy and paste this link/);
});
