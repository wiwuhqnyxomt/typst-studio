/**
 * How a project is known without its document.
 *
 * A project is two things. Its listing — an id, a name, dates, an owner, access, a thumbnail,
 * packages, a folder: what a dashboard, a quota or an access check needs. And its document:
 * files, comments, members, share tokens, settings — everything only the editor needs. The
 * listing is a few hundred bytes; the document is where the bulk is.
 *
 * The store keeps the listing in columns and the document as one text, a project object holds
 * the listing whether or not it is loaded (projects.ts), and the document is read on demand.
 * This module is the one definition of that split, shared by the store, the index and the
 * database migration.
 */
import { emailAddressOf } from '../auth/users.js';

/**
 * What a project object holds whether or not its document is in memory: the client's
 * CoreProjectFields. Written to as ordinary properties, and so covered by the change marks
 * like everything else that is written.
 */
export const LISTING_KEYS = ['id', 'name', 'created', 'modified', 'owner', 'access', 'thumbnail', 'packages', 'folder'] as const;

/**
 * The keys a project document has beyond the listing. A key met later is learned
 * (projects.ts), and the keys met so far are stored so that the next start knows them too.
 * A key that code starts to write must be added here: on a project that is not loaded, a key
 * nobody knows would not bring the document in.
 */
export const DOCUMENT_KEYS = [
  'shareLinkReadOnly', 'shareLinkReviewOnly', 'shareLinkReadWrite',
  'externalMembers', 'previewed', 'pinnedVersion', 'vcs', 'sharedPackages', 'pendingInvitations',
  'settings', 'files', 'comments', '_imported',
] as const;

/** The owner's id; a string owner is taken as it is. */
export const ownerKeyOf = (project: any): string => (typeof project?.owner === 'string' ? project.owner : project?.owner?.id) ?? '';

/**
 * The most shared texts kept at once (see `sharedValue`): a world whose texts are all different
 * is parsed as before from this many on, and keeps no more than it did.
 */
const SHARED_LIMIT = 100_000;
const shared = new Map<string, any>();

function freezeDeep(value: any): any {
  if (value === null || typeof value !== 'object') return value;
  for (const item of Object.values(value)) freezeDeep(item);
  return Object.freeze(value);
}

/**
 * A listing value that many projects hold alike, parsed once for all of them.
 *
 * The owner, the access and the package list are stored as text with every project, and on a
 * real world most projects repeat a few dozen of these texts: every project of a user carries
 * that user as its owner. Parsed per project they are most of what the world weighs in memory,
 * and most of the cells every garbage collection has to walk — on a world of millions of
 * projects the difference between a collection of ten milliseconds and one of a hundred and
 * seventy. So a text is parsed once, deep-frozen, and handed to every project that carries it.
 *
 * Frozen, because a change meant for one project would otherwise reach all the others: an owner
 * is changed by writing a new one (`ownerWith`), never in place. Writing into a shared value
 * throws — in a module, where it is loud — rather than leaking.
 */
export function sharedValue(text: string): any {
  let value = shared.get(text);
  if (value === undefined) {
    value = freezeDeep(JSON.parse(text));
    if (shared.size < SHARED_LIMIT) shared.set(text, value);
  }
  return value;
}

/** A project's empty package list: one list for every project that has none. */
const NO_PACKAGES: readonly any[] = Object.freeze([]);

/**
 * The listing values of a parsed summary (projects.ts) that are shared. The whole summary
 * repeats only where nothing in it names the project — a thumbnail does — so each value that
 * can be another project's is shared on its own text: the access, the folder. An empty package
 * list is the one constant. The thumbnail is left as parsed: it names its own project.
 */
export function sharedListing(summary: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (summary.access !== undefined && summary.access !== null) out.access = sharedValue(JSON.stringify(summary.access));
  if (summary.packages !== undefined) {
    out.packages = Array.isArray(summary.packages) && summary.packages.length === 0 ? NO_PACKAGES : summary.packages;
  }
  if (summary.folder !== undefined && summary.folder !== null) out.folder = sharedValue(JSON.stringify(summary.folder));
  return out;
}

/**
 * The project's owner with some fields changed: a new value, shared with every project whose
 * owner now reads the same — as owners read at a start. A field left out is kept; one given as
 * undefined is dropped, as the store drops it.
 */
export function ownerWith(project: any, patch: Record<string, unknown>): void {
  const own = project?.owner;
  const base = own !== null && typeof own === 'object' ? own : { id: own };
  const next: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  project.owner = sharedValue(JSON.stringify(next));
}

/**
 * The keys a project's external members are known under: `id:<user id>` for the member's user
 * and for the member entry itself when it differs, `mail:<address>` for the e-mail.
 */
/**
 * The keys a project's external members are known under: `id:<user id>` for the member's user
 * and for the member entry itself when it differs, `mail:<address>` for the e-mail — read
 * from the member's user, where every access check reads it too.
 */
export function memberKeysOf(project: any): string[] {
  const keys = new Set<string>();
  for (const m of project?.externalMembers ?? []) {
    const byUser = m?.user?.id;
    const own = m?.id;
    if (byUser) keys.add(`id:${byUser}`);
    if (own && own !== byUser) keys.add(`id:${own}`);
    const address = emailAddressOf(m?.user);
    if (address) keys.add(`mail:${address.toLowerCase()}`);
  }
  return [...keys];
}

/** The keys a user is known under as an external member. */
export const memberKeysFor = (userId: string, emails: string[]): string[] => [
  `id:${userId}`,
  ...emails.map((mail) => `mail:${String(mail).toLowerCase()}`),
];

/**
 * Every key a project is found under: its id, its share tokens, the ids of its files.
 * Kept in the `project_keys` table, so that a lookup never has to read a document.
 */
export function lookupKeysOf(project: any): Array<[key: string, kind: string]> {
  const keys: Array<[string, string]> = [[project.id, 'id']];
  for (const [field, kind] of [['shareLinkReadOnly', 'read'], ['shareLinkReviewOnly', 'review'], ['shareLinkReadWrite', 'write']] as const) {
    if (project[field]) keys.push([project[field], kind]);
  }
  for (const file of project.files ?? []) if (file?.id) keys.push([file.id, 'file']);
  return keys;
}

/** A project as stored, as an object: its document without the constant feature list, which is attached in memory. */
export function documentPart(project: any): Record<string, any> {
  const { features, ...document } = project ?? {};
  return document;
}

/** A project as stored: its document as JSON text. */
export const serializeDocument = (project: any): string => JSON.stringify(documentPart(project));

/** The listing columns of a project row. Reads the listing only — never the document. */
export function listingOf(project: any) {
  return {
    ownerId: project.owner?.id ?? null,
    folderId: project.folder?.id ?? null,
    name: String(project.name ?? ''),
    created: Number(project.created || 0),
    modified: Number(project.modified || 0),
    /** The owner as the document has it, JSON text; '' when there is none. */
    owner: project.owner == null ? '' : JSON.stringify(project.owner),
    /** `access`, `thumbnail`, `packages` and `folder` as the document has them, JSON text. */
    summary: JSON.stringify({
      access: project.access ?? null,
      thumbnail: project.thumbnail ?? null,
      packages: project.packages ?? [],
      folder: project.folder ?? null,
    }),
  };
}

/** The bytes in a project's files, as the quota over a listing needs them. */
export function byteSizeOf(project: any): number {
  let size = 0;
  for (const file of project.files ?? []) size += Number(file?.size || 0);
  return size;
}
