/**
 * The project list, with a project's document in memory only while the project is in use.
 *
 * Every project of every user sits in one list, because the editor's views and resolvers were
 * written against that list. Reading every document into it at startup made the heap — and the
 * garbage collector with it — grow with everybody's data: at a million projects the server spent
 * most of its time collecting. So a project that is not in use holds only its listing (project-
 * shape.ts): id, name, dates, owner, access, thumbnail, packages, folder. The first access to
 * any other field reads the document from the store and fills the same object in; after ten
 * idle minutes (engine.ts) the document is dropped again. The object's identity never changes,
 * so no reference to it can go stale.
 *
 * Two rules make this safe to use everywhere a plain project object was used before:
 *
 *   - the listing fields are ordinary properties: a spread, `Object.entries`, a GraphQL
 *     projection all see them, loaded or not;
 *   - a document field is a property of the object's prototype until it is read: reading it
 *     loads the document, and from then on it is an ordinary property too. Whatever serialises
 *     a project (`toJSON`) gets its whole document.
 *
 * A write to a document field therefore always implies the document is in memory, where the
 * store's comparison finds it should no mark have reported it.
 */
import { DOCUMENT_KEYS, LISTING_KEYS, documentPart, sharedListing, sharedValue } from './project-shape.js';
import type { ProjectRow } from './store.js';

/** What a project object holds whether or not its document is in memory. */
const ALWAYS = new Set<string>([...LISTING_KEYS, '__typename']);

/** True on a project object made here whose document is in memory; false while it is not. */
const LOADED = Symbol('loaded');
/** When its document was last brought in or touched (ms); not a key of the document. */
const TOUCHED = Symbol('touched');

export interface ProjectsContext {
  /** The project's stored document, as text; null when the store has none. */
  read: (id: string) => string | null;
  /** The document was just read into the object, as it was stored: nothing repaired yet. */
  onLoad?: (project: any) => void;
  /** The document was just read: normalise it, and report whatever had to be repaired. */
  onRead?: (project: any) => void;
  /** The document was just dropped from memory. */
  onCool?: (project: any) => void;
  /** Called before LRU eviction; return false to keep the project in memory. */
  canCool?: (project: any) => boolean;
  /** Maximum number of loaded project documents kept in memory (0 = unlimited). */
  maxLoaded?: number;
  /** A document key nobody knew: the store remembers it for the next start. */
  onLearn?: (key: string) => void;
  /** The feature list every project carries without it being part of its document. */
  features: () => any[];
  log: (message: string) => void;
}

export interface Projects {
  /** A project whose document is not in memory, from what the store knows about it. */
  cold(row: ProjectRow): any;
  /** A project whose document is in memory: one created at runtime. */
  create(document: any): any;
  /** Makes sure the project's document is in memory. */
  load(project: any): void;
  /** Notes that the project was just used; its document stays for the idle period. */
  touch(project: any): void;
  /** Milliseconds since the document was last brought in or touched. */
  idleFor(project: any): number;
  /** Drops the document from memory. Call it only once the stored copy is known to be current. */
  cool(project: any): void;
  /** Cools oldest clean documents above `limit`, up to `budget` items per call. */
  coolExcess(limit: number, budget?: number): number;
  /** Projects whose document is currently in memory, ordered from oldest-touched to newest. */
  inMemoryProjects(): Iterable<any>;
  /** How many project documents are in memory. */
  loadedCount(): number;
  /** The document keys known beyond the listing, for the store to keep. */
  documentKeys(): string[];
  /** Documents were met with these keys: make sure a project loads on them. */
  learnKeys(keys: Iterable<string>): void;
}

/** A project made by `createProjects` whose document is in memory. */
export const isLoaded = (project: any): boolean => project?.[LOADED] === true;

/**
 * Whether a project's document is in memory, as far as a comparison is concerned: a project
 * made here once it is read — and any plain object, which is nothing but document.
 */
export const hasDocument = (project: any): boolean => project?.[LOADED] !== false;

/**
 * A project made by `createProjects` whose document is not in memory. Not one that holds a
 * key of its own beyond the listing: such a key was written through no accessor, so whatever
 * wrote it expected the document — the next save brings it in and writes all of it.
 */
export function isCold(project: any): boolean {
  if (project?.[LOADED] !== false) return false;
  for (const key of Object.keys(project)) if (!ALWAYS.has(key)) return false;
  return true;
}

const now = () => Date.now();

export function createProjects(context: ProjectsContext) {
  /**
   * The projects whose document is in memory. Whether one is, is on the project (`LOADED`);
   * this set is the count of them, and the only walk a health check needs — not the whole list,
   * which on a large world is millions of projects for the few hundred in use.
   */
  const inMemory = new Set<any>();

  function coolExcess(limit: number, budget = Infinity): number {
    if (limit <= 0 || inMemory.size <= limit) return 0;
    let cooled = 0;
    for (const candidate of inMemory) {
      if (context.canCool && !context.canCool(candidate)) continue;
      cool(candidate);
      cooled++;
      if (inMemory.size <= limit || cooled >= budget) break;
    }
    return cooled;
  }

  function cool(project: any): void {
    if (project?.[LOADED] !== true) return;
    for (const key of Object.keys(project)) if (!ALWAYS.has(key)) delete project[key];
    project[LOADED] = false;
    inMemory.delete(project);
    context.onCool?.(project);
  }
  const known = new Set<string>(DOCUMENT_KEYS);

  /** When a project's document was last brought in or touched: a property of the project, not a key of its document. */
  const setTouched = (project: any, at: number): void => {
    Object.defineProperty(project, TOUCHED, { value: at, writable: true, enumerable: false, configurable: true });
  };
  const touchedAt = (project: any): number => project[TOUCHED] ?? 0;

  /** An own data property, bypassing the accessor that would otherwise run. */
  const field = (project: any, key: string, value: unknown): void => {
    Object.defineProperty(project, key, { value, writable: true, enumerable: true, configurable: true });
  };

  function load(project: any): void {
    // Not made here, or already in memory: nothing to do. (A plain object is nothing but document.)
    if (project?.[LOADED] !== false) return;
    const text = context.read(project.id);
    if (text == null) {
      context.log(`project ${project.id} has no stored document`);
      return;
    }
    // Parsed before anything is marked: a document that cannot be parsed leaves the project as
    // it was — not in memory, so never compared or written as if it were — and the error
    // reaches whoever asked for the field.
    const document = JSON.parse(text);
    project[LOADED] = true; // first: nothing below may trigger another read
    setTouched(project, now());
    inMemory.add(project);
    // Written through no accessor before the document came in: set aside, so that the object
    // is taken as it was stored, and put back afterwards as the changes they are.
    let foreign: Map<string, unknown> | null = null;
    for (const key of Object.keys(project)) {
      if (!ALWAYS.has(key)) {
        if (!foreign) foreign = new Map();
        foreign.set(key, project[key]);
      }
    }
    if (foreign) for (const key of foreign.keys()) delete project[key];
    for (const [key, value] of Object.entries(document)) {
      if (!ALWAYS.has(key) && key !== 'features') field(project, key, value);
    }
    for (const key of Object.keys(document)) {
      if (!ALWAYS.has(key) && key !== 'features' && !known.has(key)) learnKeys([key]);
    }
    field(project, 'features', context.features());
    context.onLoad?.(project);
    if (foreign) for (const [key, value] of foreign) field(project, key, value);
    context.onRead?.(project);
  }

  function learnKeys(keys: Iterable<string>): void {
    for (const key of keys) {
      if (ALWAYS.has(key) || key === 'features' || key === 'toJSON' || known.has(key)) continue;
      known.add(key);
      defineField(key);
      context.onLearn?.(key);
    }
  }

  const prototype: any = {
    // whatever serialises a project — an export, a copy — gets its whole document
    toJSON(this: any) {
      load(this);
      return documentPart(this);
    },
  };
  Object.defineProperty(prototype, 'features', {
    get: () => context.features(),
    set(this: any, value) {
      field(this, 'features', value);
    },
    configurable: true,
  });

  function defineField(key: string): void {
    Object.defineProperty(prototype, key, {
      // Only an object without a property of its own for `key` comes here. Reading it brings the
      // document in; if there is none — nothing stored, or the key was deleted — it stays absent.
      get(this: any) {
        load(this);
        return Object.hasOwn(this, key) ? this[key] : undefined;
      },
      set(this: any, value: unknown) {
        load(this);
        field(this, key, value);
      },
      configurable: true,
    });
  }
  for (const key of known) defineField(key);

  return {
    cold(row) {
      const summary = JSON.parse(row.summary);
      const project = Object.create(prototype);
      Object.assign(
        project,
        {
          id: row.id,
          name: row.name,
          created: row.created,
          modified: row.modified,
          // The owner, the access, the folder and an empty package list are shared with every
          // project that carries the same (sharedValue, sharedListing): most of a large world,
          // and most of what every collection of it has to walk.
          owner: row.owner ? sharedValue(row.owner) : undefined,
          __typename: 'Project',
        },
        summary,
        sharedListing(summary),
      );
      project[LOADED] = false;
      return project;
    },
    create(document) {
      const project = Object.create(prototype);
      project[LOADED] = true;
      setTouched(project, now());
      inMemory.add(project);
      for (const [key, value] of Object.entries(document)) {
        field(project, key, value);
        if (!ALWAYS.has(key) && key !== 'features' && !known.has(key)) learnKeys([key]);
      }
      if (!Object.hasOwn(project, 'features')) field(project, 'features', context.features());
      return project;
    },
    load,
    touch(project) {
      if (project?.[LOADED] === true) {
        setTouched(project, now());
        inMemory.delete(project);
        inMemory.add(project);
      }
    },
    idleFor(project) {
      return project?.[LOADED] === true ? now() - touchedAt(project) : 0;
    },
    cool,
    coolExcess,
    inMemoryProjects: () => inMemory,
    loadedCount: () => inMemory.size,
    documentKeys: () => [...known],
    learnKeys,
  };
}
