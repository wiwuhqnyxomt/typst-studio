// Boot-time project prefetch. Imported ONLY by boot.ts, whose body must run
// before the rest of the module graph resolves in dev — so this module stays
// dependency-light on purpose: no React, no CodeMirror, no editor imports.
//
// What it buys: the project files query and the main file's yjs document are
// the two network hops the first compile serially waits on. Starting them at
// first module evaluation (HTML parse + tiny script) instead of at the
// EditorView mount effect overlaps them with the whole React/CodeMirror
// module graph — the graph the bundled app (GT) never pays for because it
// ships one file. On module-graph-heavy engines (Safari/WebKit, Firefox)
// this is the difference between compiling at ~450ms and ~650ms.

let filesPromise: Promise<any> | null = null;
const yjsPrefetch = new Map<string, Promise<ArrayBuffer | null>>();

export const PROJECT_FILES_QUERY = `query ProjectFiles($id: ID!) {
  project(id: $id) {
    ... on Project {
      id
      name
      compilerVersion
      owner { id name }
      vcs { branch provider url aheadCommits behindCommits }
      files { id name size _seed version isMultiplayable magicKind lastChange { date } }
    }
  }
}`;

async function fetchProjectFiles(projectId: string): Promise<any> {
  const res = await fetch('/v1/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operationName: 'ProjectFiles', query: PROJECT_FILES_QUERY, variables: { id: projectId } }),
  });
  const json = await res.json();
  if (json?.errors?.length) {
    const first = json.errors[0];
    throw new Error(typeof first?.message === 'string' && first.message ? first.message : 'Request failed.');
  }
  return json?.data ?? {};
}

/** Start fetching the yjs bytes for `fileId` once; consumers share the body. */
export function startYjsPrefetch(projectId: string, fileId: string): Promise<ArrayBuffer | null> {
  const existing = yjsPrefetch.get(fileId);
  if (existing) return existing;
  const task = fetch(`/v1/files/${projectId}/${fileId}/yjs`)
    .then((res) => (res.ok ? res.arrayBuffer() : null))
    .catch(() => null);
  yjsPrefetch.set(fileId, task);
  return task;
}

/**
 * Kick off the whole project pipeline at boot time. Safe to call more than
 * once (idempotent per session); a no-op outside a /project/:id route.
 */
export function startProjectPrefetch(): void {
  const match = location.pathname.match(/^\/project\/([^/]+)/);
  if (!match || filesPromise) return;
  const projectId = match[1];
  filesPromise = fetchProjectFiles(projectId)
    .then((data) => {
      // The main .typ file's yjs document is the compile's remaining input —
      // start it the moment the file id is known (EditorView consumes these
      // same promises; a duplicate fetch would only add a cache round-trip).
      const files: Array<{ id: string; name: string }> = data?.project?.files ?? [];
      const main = files.find((f) => f.name === 'main.typ') ?? files.find((f) => f.name.endsWith('.typ')) ?? files[0];
      if (main) void startYjsPrefetch(projectId, main.id);
      return data;
    })
    .catch((err) => {
      // A failed prefetch must not poison the session: clear it so the next
      // loadProject call starts a fresh attempt instead of reusing the error.
      filesPromise = null;
      throw err;
    });
}

/**
 * Consume the prefetched ProjectFiles promise for `projectId`, if one is in
 * flight. Single-shot: after the first taker, later loadProject calls (socket
 * refresh, file-tree events) run their own query as before.
 */
export function takeProjectPrefetch(): Promise<any> | null {
  if (!filesPromise) return null;
  const task = filesPromise;
  filesPromise = null;
  return task;
}

/**
 * Consume the prefetched yjs bytes for `fileId`, if any. Single-shot per id
 * (the body can only be read once); callers falling back to their own fetch
 * on `null` keep the old behavior on prefetch failure.
 */
export function takeYjsPrefetch(fileId: string): Promise<ArrayBuffer | null> | null {
  const task = yjsPrefetch.get(fileId);
  if (!task) return null;
  yjsPrefetch.delete(fileId);
  return task;
}
