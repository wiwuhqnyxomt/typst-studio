/**
 * Files as the editor changes them: renaming them, making one a bibliography a reference manager
 * keeps fresh, taking one to editable text or back, and deleting. What is authorized is the project
 * the files are of, and every file named must be one it holds. Bytes are stored through the file
 * service, as every stored file is.
 */
import { withPolicy, type OperationContext, type OperationTable, type Policy } from '../operation.js';
import { firstListedFile, firstUpdatedFile, fileVariable, projectOf, projectVariable } from '../targets.js';
import { isValidProjectFilePath } from '../../editor/file-paths.js';
import type { FileService } from '../../editor/services/file.service.js';

const problem = (message: string) => ({ data: null, errors: [{ message }] });

/** What these operations act on, and what the caller needs there. */
const POLICY = {
  UpdatesFileMutation: { scope: 'file', grant: 'write', target: firstUpdatedFile, missing: () => problem('Invalid file update.') },
  CreateMagicFileMutation: { scope: 'project', grant: 'write', target: projectOf },
  DeleteFilesMutation: {
    scope: 'file',
    grant: 'write',
    target: firstListedFile,
    missing: ({ vars }) =>
      !Array.isArray(vars?.ids) || vars.ids.length === 0 || vars.ids.some((id: unknown) => typeof id !== 'string')
        ? problem('Select at least one valid file to delete.')
        : problem('Files must exist in the same project.'),
  },
  ConvertToEditableTextMutation: { scope: 'file', grant: 'write', target: fileVariable, missing: () => problem('File not found.') },
  DisenchantFileMutation: { scope: 'project', grant: 'write', target: projectVariable },
  ForceMagicFileSyncMutation: { scope: 'project', grant: 'write', target: projectVariable },
  ForceMagicBlobSyncMutation: { scope: 'project', grant: 'write', target: projectVariable },
} satisfies Record<string, Policy>;

export function createFileResolvers(deps: Record<string, any>): OperationTable {
  const files: FileService = deps.files;
  const {
      broadcastRefresh, fileView, genId, getAuthDbConnection,
      handleRevokedConnection, integrations, log, now, persistState, seedDocText,
      touchProject, writeSeed, ydocFor,
  } = deps;

  /**
   * The bibliography a reference manager answers for a magic file's query. A revoked authorization
   * is the caller's to reconnect; any other failure is returned as such — never as an empty text,
   * which a sync would write over the file.
   */
  async function bibliographyOf(ctx: OperationContext, magicKind: string, query: any): Promise<{ text: string } | { failed: string }> {
    try {
      const connRow = getAuthDbConnection(ctx.userId, magicKind.toLowerCase());
      // the reference's "Personal library" / "All …" markers mean no group / the whole library
      const group = (g: unknown): string | null => (g === 'personal' || g === 'all' || g == null ? null : String(g));
      if (magicKind === 'ZOTERO') {
        return { text: await integrations.fetchZoteroBibTeX(connRow || {}, {
          collectionId: query.zotero?.collection || query.zotero?.collectionKey || query.zotero?.id || 'all',
          groupId: group(query.zotero?.group ?? query.zotero?.groupId),
        }) };
      }
      return { text: await integrations.fetchMendeleyBibTeX(connRow || {}, {
        folderId: query.mendeley?.folder || query.mendeley?.folderId || query.mendeley?.id || null,
        groupId: group(query.mendeley?.group ?? query.mendeley?.groupId),
      }) };
    } catch (e) {
      if (integrations.isAuthRevokedError(e)) {
        handleRevokedConnection(ctx.userId, magicKind.toLowerCase());
        throw new Error(`Your ${magicKind} access was revoked or expired on the service provider. Please reconnect in Account Settings.`);
      }
      log(`  failed to reach ${magicKind}: ${e.message}`);
      return { failed: e.message };
    }
  }

  /** Puts a file's fresh text where its text lives: its document, its seed, and the copy kept for download. */
  async function refill(p: any, f: any, content: string): Promise<void> {
    const bytes = Buffer.from(content, 'utf8');
    await files.writeBlob(p.id, f.id, bytes);
    f.size = bytes.length;
    f._seed = content;
    writeSeed(p.id, f.id, content);
    const doc = ydocFor(p.id, f.id);
    const text = doc.getText('text');
    doc.transact(() => {
      text.delete(0, text.length);
      text.insert(0, content);
    });
    f.isMultiplayable = true;
    f.etag = genId();
    f.lastChange = { date: now(), __typename: 'Change' };
    f.version = String(Number(f.version || '0') + 1);
    touchProject(p);
    persistState();
    broadcastRefresh(0, 1, [f.id], [p.id]);
  }

  /** Asks a synced file's reference manager for its text, and puts the text into the file. */
  async function forceMagicFileSync(vars: any, ctx: OperationContext) {
    const { project: p } = ctx;
    const f = p.files.find((x) => x.id === vars.id);
    if (!f) return { data: { forceMagicFileSync: null } };
    if (f.magicKind !== 'ZOTERO' && f.magicKind !== 'MENDELEY') {
      f.lastChange = { date: now(), __typename: 'Change' };
      persistState();
      broadcastRefresh(0, 1, [f.id], [p.id]);
      return { data: { forceMagicFileSync: fileView(f) } };
    }
    const answer = await bibliographyOf(ctx, f.magicKind, f.magic ?? {});
    if ('failed' in answer) return problem(`The file could not be synced: ${f.magicKind === 'ZOTERO' ? 'Zotero' : 'Mendeley'} did not answer. The file is as it was.`);
    try {
      await refill(p, f, answer.text);
    } catch (e) {
      log(`  magic file's fresh text not stored: ${e.message}`);
      return problem('The file could not be stored.');
    }
    return { data: { forceMagicFileSync: fileView(f) } };
  }

  return withPolicy(POLICY, {
  "UpdatesFileMutation":   async (vars, { project: owner }) => {

          const updates = vars.updates ?? [];
          if (!Array.isArray(updates) || !updates.length ||
              updates.some((u) => !owner.files.some((f) => f.id === u.id) || !isValidProjectFilePath(u.fileName)) ||
              new Set(updates.map((u) => u.id)).size !== updates.length) {
            return problem('Invalid file update.');
          }
          const updatedIds = new Set(updates.map((u) => u.id));
          const names = new Set(owner.files.filter((f) => !updatedIds.has(f.id)).map((f) => f.name));
          for (const u of updates) {
            if (names.has(u.fileName)) {
              return problem(`A file named "${u.fileName}" already exists.`);
            }
            names.add(u.fileName);
          }
          const out = [];
          for (const u of updates) {
            const f = owner.files.find((x) => x.id === u.id);
            f.name = u.fileName;
            f.lastChange = { date: now(), __typename: 'Change' };
            out.push({ id: f.id, name: f.name, __typename: 'File' });
          }
          touchProject(owner); persistState();
          broadcastRefresh(0 /* File */, 1 /* Update */, out.map((f) => f.id), [owner.id]);
          return { data: { updateFiles: out } };
  },
  "CreateMagicFileMutation":   async (vars, ctx) => {

          const { project: owner, pid } = ctx;
          if (!isValidProjectFilePath(vars.name)) {
            return problem('Invalid file path.');
          }
          const taken = () => problem(`A file named "${vars.name}" already exists.`);
          if (owner.files.some((f) => f.name === vars.name)) return taken();

          const m = vars.magic ?? {};
          const magicKind = m.zotero ? 'ZOTERO' : m.mendeley ? 'MENDELEY' : 'REMOTE';
          const fid = genId();
          // A new file starts empty where the reference manager does not answer; a sync fills it later.
          let bibContent = '';
          if (magicKind === 'ZOTERO' || magicKind === 'MENDELEY') {
            const answer = await bibliographyOf(ctx, magicKind, m);
            if ('text' in answer) bibContent = answer.text;
            // the name may have been taken while the reference manager was asked
            if (owner.files.some((f) => f.name === vars.name)) return taken();
          }
          const bibBuf = Buffer.from(bibContent, 'utf8');
          const f = files.record({
            id: fid, name: vars.name, kind: 'document', size: bibBuf.length, text: bibContent, version: '0',
            magicKind,
            magic: magicKind === 'REMOTE' ? {
              __typename: 'MagicFileRemote',
              url: m.remote?.url ?? '',
              method: m.remote?.method ?? 'GET',
              auth: m.remote?.auth ?? null,
              body: m.remote?.body ?? null,
            } : null,
            etag: genId(),
          });

          // Seed multiplayer document so its contents are immediately visible in the editor
          seedDocText(pid, fid, bibContent);

          // Also persist raw blob for export and downloads
          try {
            await files.writeBlob(pid, fid, bibBuf);
          } catch (e) {
            log(`  magic file's copy for download not stored: ${e.message}`);
            return problem('The file could not be stored.');
          }

          owner.files.push(f);
          touchProject(owner);
          persistState();
          broadcastRefresh(0, 0 /* Create */, [f.id], [owner.id]);
          return { data: { createMagicFile: fileView(f) } };
  },
  "DeleteFilesMutation":   async (vars, { project: owner }) => {

          const ids: string[] = vars.ids ?? [];
          if (ids.some((id) => !owner.files.some((f) => f.id === id))) return problem('Files must exist in the same project.');
          // typst.app returns the deleted ids; the client maps them to cache ids
          // to prune File objects, so a boolean here breaks the update() call
          const removed = ids.filter((id) => files.remove(owner, id));
          touchProject(owner); persistState();
          broadcastRefresh(0, 2 /* Delete */, ids, [owner.id]);
          return { data: { deleteFiles: removed } };
  },
  "ConvertToEditableTextMutation":   async (vars, { project: owner }) => {

          const f = owner.files.find((x) => x.id === vars.id);
          if (f) { f.isMultiplayable = true; f.magicKind = null; f.magic = null; f.version = String(Number(f.version || '1') + 1); persistState(); }
          broadcastRefresh(0, 1, [vars.id], [owner.id]);
          return { data: { convertToEditableText: f ? fileView(f) : null } };
  },
  "DisenchantFileMutation":   async (vars, { project: p }) => {

          // turn a synced (magic) bibliography back into a regular file
          const f = p.files.find((x) => x.id === vars.id);
          if (f) {
            f.magicKind = null;
            f.magic = null;
            f.version = String(Number(f.version || '1') + 1);
            persistState();
            broadcastRefresh(0 /* File */, 1 /* Update */, [f.id], [p.id]);
          }
          return { data: { disenchantFile: f ? fileView(f) : null } };
  },

  // the editor asks for a synced file's fresh text under either name
  "ForceMagicFileSyncMutation":   forceMagicFileSync,
  "ForceMagicBlobSyncMutation":   forceMagicFileSync,
  });
}
