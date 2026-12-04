// A session's life as the server's own memory must see it. Nearly every request is answered from
// what is kept of the session behind its token and of its user (auth/sessions.ts, auth/users.ts);
// these show that whatever ends a session, or changes its user, is seen by the very next request.
// Every step is bounded — a request that cannot be decided fails its check instead of hanging.
// usage: session-check.mjs <base> <the first account's password>     prod-check.sh runs it
const [, , base, PASSWORD = 'a-probe-password'] = process.argv;
let failures = 0;
const ok = (text) => console.log(`ok    ${text}`);
const fail = (text) => { failures++; console.log(`FAIL  ${text}`); };
const expect = (condition, text) => (condition ? ok(text) : fail(text));
setTimeout(() => { fail('the session probe did not finish in 30 seconds'); process.exit(failures); }, 30_000);

const call = (cookie, method, path, body) =>
  fetch(`${base}${path}`, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  }).then(async (res) => ({
    status: res.status,
    cookie: res.headers.getSetCookie?.().map((c) => c.split(';')[0]).join('; '),
    body: await res.json().catch(() => null),
  }));
const signIn = (email) => call(null, 'POST', '/api/signin', { email, password: PASSWORD });
/** A dashboard as its user asks for it: the user it is answered with, or null when nobody is signed in. */
const dashboardUser = async (cookie) => (await call(cookie, 'POST', '/v1/graphql', { operationName: 'DashboardContent', variables: {}, query: 'query DashboardContent { __typename }' })).body?.data?.user ?? null;
const email = `session-check-${Date.now().toString(36)}@example.invalid`;

const admin = (await signIn('admin@example.invalid')).cookie;
expect(!!admin, 'the first account signs in');
const made = await call(admin, 'POST', '/api/admin/users', { name: 'Session Check', email, password: PASSWORD });
const userId = made.body?.user?.id ?? (await call(admin, 'GET', '/api/admin/users')).body?.users?.find((u) => u.emails?.some((e) => e.address === email))?.id;
expect(!!userId, `an account to hold the sessions (${made.status})`);

const first = (await signIn(email)).cookie;
const second = (await signIn(email)).cookie;
expect(!!first && !!second && first !== second, 'the account signs in twice: two sessions');
expect((await dashboardUser(first))?.id === userId, 'the first session is answered from the start');
expect((await dashboardUser(second))?.id === userId, 'the second session is answered from the start');
expect((await dashboardUser(first))?.id === userId, 'and again, from what was kept of the session');

const out = await call(first, 'POST', '/api/signout');
expect(out.status === 200 && (await dashboardUser(first)) === null, 'signed out: that cookie is nobody\'s on the very next request');
expect((await dashboardUser(first)) === null, 'and stays nobody\'s, though the answer is now kept too');
expect((await dashboardUser(second))?.id === userId, 'the account\'s other session is untouched by it');

const disable = await call(admin, 'PATCH', `/api/admin/users/${userId}`, { disabled: true });
expect(disable.status === 200 && (await dashboardUser(second)) === null, 'disabled by an administrator: refused on the very next request');
const enabled = await call(admin, 'PATCH', `/api/admin/users/${userId}`, { disabled: false });
expect(enabled.status === 200 && (await dashboardUser(second)) === null, 'enabled again: the sessions the disabling ended stay ended');
const third = (await signIn(email)).cookie;
expect((await dashboardUser(third))?.id === userId, 'a sign-in after that is answered as itself');

const renamed = await call(admin, 'PATCH', `/api/admin/users/${userId}`, { name: 'Renamed by an administrator' });
expect(renamed.status === 200 && (await dashboardUser(third))?.name === 'Renamed by an administrator', 'renamed by an administrator: the next dashboard says the new name');
expect((await dashboardUser(third))?.name === 'Renamed by an administrator', 'and keeps saying it');

expect((await dashboardUser(`typst-session=made-up-${Date.now()}`)) === null, 'a cookie that is nobody\'s session is refused');
expect((await dashboardUser(`typst-session=made-up-${Date.now()}`)) === null, 'and again, though that answer is kept too');
expect((await dashboardUser((await signIn(email)).cookie))?.id === userId, 'a fresh sign-in is answered as itself');

process.exit(failures);
