/**
 * Comments and their replies. A comment belongs to a file of a project; what is authorized is the
 * project, and the file a comment is made on must be one the project holds.
 */
import { withPolicy, type OperationContext, type Policy } from '../operation.js';
import { projectOf } from '../targets.js';

const onProject = { scope: 'project', grant: 'write', target: projectOf } as const;

/** What these operations act on, and what the caller needs there. */
const POLICY = {
  CreateCommentMutation: onProject,
  EditCommentMutation: onProject,
  ResolveCommentMutation: onProject,
  DeleteCommentMutation: onProject,
  CreateCommentReplyMutation: onProject,
  EditCommentReplyMutation: onProject,
  DeleteCommentReplyMutation: onProject,
} satisfies Record<string, Policy>;

export function createCommentResolvers(deps: Record<string, any>) {
  const { broadcastRefresh, commentView, userRef, genId, now, persistState } = deps;

  const commentOf = (ctx: OperationContext, id: unknown) => ctx.project.comments.find((x: any) => x.id === id);

  return withPolicy(POLICY, {
  "CreateCommentMutation":   async (vars, ctx) => {

          // A comment is on a file of its project; one that names no file is on the project itself.
          if (vars.file !== undefined && !ctx.project.files.some((f: any) => f.id === vars.file)) {
            return { data: null, errors: [{ message: 'Not a file of this project.' }] };
          }
          const c = {
            id: genId(), fileId: vars.file,
            createdBy: userRef(ctx.userId),
            created: now(), modified: now(), content: vars.content,
            resolved: false, from: vars.from, to: vars.to, replies: [], __typename: 'Comment',
          };
          ctx.project.comments.push(c); persistState();
          broadcastRefresh(2 /* Comment */, 0, [c.id], [ctx.pid]);
          return { data: { createComment: commentView(c) } };
  },
  "EditCommentMutation":   async (vars, ctx) => {

          const c = commentOf(ctx, vars.id);
          if (c) { c.content = vars.content; c.modified = now(); persistState(); broadcastRefresh(2, 1, [c.id], [ctx.pid]); }
          return { data: { editComment: c ? { id: c.id, content: c.content, __typename: 'Comment' } : null } };
  },
  "ResolveCommentMutation":   async (vars, ctx) => {

          const c = commentOf(ctx, vars.id);
          if (c) { c.resolved = vars.resolved; c.modified = now(); persistState(); broadcastRefresh(2, 1, [c.id], [ctx.pid]); }
          return { data: { resolveComment: c ? { id: c.id, resolved: c.resolved, __typename: 'Comment' } : null } };
  },
  "DeleteCommentMutation":   async (vars, ctx) => {

          ctx.project.comments = ctx.project.comments.filter((x) => x.id !== vars.id);
          persistState(); broadcastRefresh(2, 2, [vars.id], [ctx.pid]);
          return { data: { deleteComment: true } };
  },
  "CreateCommentReplyMutation":   async (vars, ctx) => {

          const c = commentOf(ctx, vars.comment);
          const r = {
            id: genId(), createdBy: userRef(ctx.userId),
            created: now(), modified: now(), content: vars.content, __typename: 'CommentReply',
          };
          if (c) { c.replies.push(r); c.modified = now(); persistState(); broadcastRefresh(2, 1, [c.id], [ctx.pid]); }
          return { data: { createCommentReply: r } };
  },
  "EditCommentReplyMutation":   async (vars, ctx) => {

          for (const c of ctx.project.comments) {
            const r = c.replies.find((x) => x.id === vars.reply);
            if (r) { r.content = vars.content; r.modified = now(); persistState(); broadcastRefresh(2, 1, [c.id], [ctx.pid]); }
          }
          return { data: { editCommentReply: { id: vars.reply, content: vars.content, __typename: 'CommentReply' } } };
  },
  "DeleteCommentReplyMutation":   async (vars, ctx) => {

          for (const c of ctx.project.comments) c.replies = c.replies.filter((x) => x.id !== vars.reply);
          persistState();
          return { data: { deleteCommentReply: true } };
  },
  });
}
