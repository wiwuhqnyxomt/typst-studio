/**
 * The GraphQL response's type names — a compatibility layer, kept to itself.
 *
 * Apollo normalises the cache by `__typename` + `id`. A real GraphQL server always includes
 * `__typename` (the client adds it to every selection set), so a response without it is not just
 * cosmetic: `identify(obj)` returns undefined, `cache.modify({id: identify(user)})` then writes to
 * the wrong entity, and mutations that update the cache in place (add/delete email) appear to do
 * nothing until the page is reloaded.
 *
 * This server has no schema: it answers a captured client operation by operation, and most views
 * build plain objects. So every answer goes through `withTypenames`, which gives each object its
 * own type name where it has one, and else the one its field has always meant. That inference is
 * the layer's weakness — a field name is not a type — and so it is held to two rules: the views of
 * the operations that carry most of the traffic name every object they build (those answers are
 * not walked), and nothing is taken on trust. With GRAPHQL_TYPENAMES_AUDIT set, every answer is
 * walked all the same and one the walk would have changed is said in the log — the fuzzer and the
 * kit run with it. Without it, the first hundred answers after a start are walked, and said
 * likewise: a view that loses a type name is heard of at the next start, and in the tests before
 * that.
 */
const TYPENAME_BY_FIELD: Record<string, string> = {
  user: 'User', users: 'User', owner: 'User', createdBy: 'User', author: 'User',
  member: 'User', members: 'User', editor: 'User',
  email: 'Email', emails: 'Email',
  project: 'Project', projects: 'Project', externalProjects: 'Project',
  file: 'File', files: 'File',
  folder: 'Folder', folders: 'Folder', parent: 'Folder',
  team: 'Team', teams: 'Team',
  comment: 'Comment', comments: 'Comment', replies: 'CommentReply', reply: 'CommentReply',
  session: 'Session', sessions: 'Session',
  access: 'Access', thumbnail: 'ProjectThumbnail',
  subscription: 'UserSubscription', subscriptions: 'SubscriptionLike',
  invitation: 'ProjectInvitation', projectInvitations: 'ProjectInvitation',
  teamInvitations: 'TeamInvitation', pendingInvitations: 'ProjectInvitation',
  externalMembers: 'ProjectMember',
  package: 'Package', packages: 'Package', releases: 'PackageRelease',
  feature: 'Feature', features: 'Feature',
  vcs: 'ProjectVcs', vcsProjects: 'ProjectVcs', repositories: 'VcsRepository',
  backendUser: 'VcsBackendUser', vcsConnections: 'VcsConnection',
  magic: 'MagicFileRemote',
  storageUsage: 'StorageUsage', headsUp: 'HeadsUp', feed: 'FeedItem',
  domain: 'Domain', domains: 'Domain', idp: 'Idp', idps: 'Idp',
  lastChange: 'Change', change: 'Change', terms: 'TermsInfo',
  zotero: 'ZoteroUser', mendeley: 'MendeleyUser',
  personalWorkspace: 'User',
  token: 'AccessToken', tokens: 'AccessToken',
  connection: 'OAuthConnection', connections: 'OAuthConnection',
  sso: 'EmailSso',
};

// GraphQL errors carry their machine-readable code in `extensions.code`; the
// client maps that to its Issues table (TEAM_MEMBER_ALREADY_INVITED ->
// "The email address is already invited to the team."). A bare top-level
// `code` is ignored and the toast falls back to "An unknown error occurred".
function normalizeErrors(result: any): any {
  if (!result || !Array.isArray(result.errors)) return result;
  result.errors = result.errors.map((err: any) => {
    if (!err || typeof err !== 'object' || err.extensions) return err;
    const { code, ...rest } = err;
    return code ? { ...rest, extensions: { code } } : err;
  });
  return result;
}

/**
 * Gives every object of a result its GraphQL `__typename`, as the client's cache expects: its own
 * where it has one, else its field's. An object that needs none — and below which none is needed
 * — is returned as it is: the views already name nearly everything they build, and copying each
 * answer object by object, leaf by leaf, cost as much as dispatching the answer.
 */
function withTypenames(value: any, hint: string | null = null, depth = 0): any {
  if (depth > 24 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const singular = hint?.endsWith('s') ? hint.slice(0, -1) : hint;
    let out: any[] | null = null;
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (item === null || typeof item !== 'object') continue;
      const next = withTypenames(item, singular, depth + 1);
      if (next !== item) (out ??= value.slice())[i] = next;
    }
    return out ?? value;
  }
  const own = value.__typename ?? (hint ? TYPENAME_BY_FIELD[hint] ?? null : null);
  let out: Record<string, any> | null = null;
  for (const key of Object.keys(value)) {
    if (key === '__typename') continue;
    const child = value[key];
    if (child === null || typeof child !== 'object') continue;
    const next = withTypenames(child, key, depth + 1);
    if (next === child) continue;
    out ??= own ? { __typename: own, ...value } : { ...value };
    if (own) out.__typename = own; // in place of a null one, keeping its first position
    out[key] = next;
  }
  if (out) return out;
  // nothing below changed: a copy only where the object itself lacks its typename (in place
  // of a null one, if that is what it has)
  if (!own || value.__typename) return value;
  const named: Record<string, any> = { __typename: own };
  for (const key of Object.keys(value)) if (key !== '__typename') named[key] = value[key];
  return named;
}

/**
 * The operations whose answers their views build already named — every object with its
 * `__typename`. Their answers are returned without the walk that gives the others their type
 * names: on a project page that walk was a third of the request.
 */
const NAMED_BY_THEIR_VIEWS = new Set(['DashboardContent', 'ProjectFiles', 'EditProject']);
const AUDIT_TYPENAMES = /^(1|true|yes|on)$/i.test(process.env.GRAPHQL_TYPENAMES_AUDIT ?? '');
const answersWalkedAtStart = 100;
let answersWalked = 0;
const saidOf = new Set<string>();

/** Where `b` has a `__typename` that `a` lacks, as paths: what the walk had to add to an answer. */
function typeNamesAdded(a: any, b: any, at = '$', out: string[] = []): string[] {
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return out;
  if (!('__typename' in a) && '__typename' in b) out.push(at);
  for (const key of Object.keys(b)) if (key in a && a[key] && typeof a[key] === 'object') typeNamesAdded(a[key], b[key], `${at}.${key}`, out);
  return out;
}

/** An answer as it goes to the client: its objects with their type names, its errors with their codes where the client reads them. */
export function normalizeResult(result: any, op = ''): any {
  const namedByViews = NAMED_BY_THEIR_VIEWS.has(op);
  if (namedByViews && !AUDIT_TYPENAMES && answersWalked >= answersWalkedAtStart) return normalizeErrors(result);
  const named = withTypenames(result);
  if (namedByViews) {
    answersWalked++;
    if (named !== result && !saidOf.has(op)) {
      saidOf.add(op);
      const at = typeNamesAdded(result, named);
      const first = at[0];
      // the object as its view built it, for whoever names it
      let built: any = result;
      for (const key of first.replace(/^\$\.?/, '').split('.').filter(Boolean)) built = built?.[key];
      const shown = built && typeof built === 'object' ? `{${Object.keys(built).slice(0, 10).map((k) => `${k}: ${JSON.stringify(built[k])?.slice(0, 40)}`).join(', ')}}` : String(built);
      const forWhom = [result?.data?.user?.id, result?.data?.project?.id].filter(Boolean).join(' on ');
      console.error(
        `[graphql] ${op}'s answer${forWhom ? ` for ${forWhom}` : ''} is not fully named by its views: the walk added type names at ${at.slice(0, 8).join(', ')} (the first: ${shown.slice(0, 420)}). ` +
          'It is held as named (NAMED_BY_THEIR_VIEWS, typenames.ts): name what its views build, or take it out of that set.',
      );
    }
  }
  return normalizeErrors(named);
}
