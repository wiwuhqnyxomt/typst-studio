import fs from 'node:fs';
import path from 'node:path';
import { setupStatus, createFirstAdmin, startSetupSession } from '../setup.js';
import { readJson, sendJson, sendHtml, clientIp, userAgent, cookieHeader } from '../http.js';
import { cookieScopeFor } from '../sessions.js';
import { PUBLIC_DIR, now } from './helpers.js';
import { readPageWithRail } from '../../rail-template.js';
import type { Route } from './types.js';

/** A static page with the templated rail stamped into its <!--RAIL--> slot. */
function sendPageWithRail(name: string, page: string, vars: Record<string, unknown> = {}): Response {
  const file = path.join(PUBLIC_DIR, name);
  if (!fs.existsSync(file)) return sendHtml(undefined, 404, '<p>Not found.</p>');
  return new Response(readPageWithRail(file, page, fs, vars), {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export const systemRoutes: Route[] = [
  // ---------- pages ----------
  {
    method: 'GET',
    pattern: '/setup',
    handler: async () => {
      if (!setupStatus().needsSetup) return new Response(null, { status: 303, headers: { Location: '/admin' } });
      return sendPageWithRail('setup.html', 'setup');
    },
  },
  // ---------- first-run setup ----------
  {
    method: 'GET',
    pattern: '/api/setup/status',
    handler: async () => sendJson(undefined, 200, setupStatus()),
  },
  {
    method: 'POST',
    pattern: '/api/setup',
    handler: async (c) => {
      const { name, email, password } = await readJson(c);
      const ip = clientIp(c);
      const user = await createFirstAdmin({ email, password, name }, ip);
      const { token, expires, user: view } = startSetupSession(user, { ip, userAgent: userAgent(c) });
      const maxAge = Math.max(0, expires - now());
      const maxAgeSec = Math.floor(maxAge / 1000);
      const scope = cookieScopeFor(c);
      const domainPart = scope.domain ? `; Domain=${scope.domain}` : '';
      const securePart = scope.secure ? '; Secure' : '';
      const cookies = [
        cookieHeader(token, maxAge, c),
        `INSECURE_SIGNED_IN=yes; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax${securePart}${domainPart}`,
        `typst-editor-session=${encodeURIComponent(String(user.id))}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax${securePart}${domainPart}`,
      ];
      return sendJson(c, 201, { user: view, expires }, { 'Set-Cookie': cookies });
    },
  },
];
