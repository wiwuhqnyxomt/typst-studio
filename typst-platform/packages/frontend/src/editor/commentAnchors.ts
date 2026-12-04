/**
 * Comment anchor codecs.
 *
 * Like typst.app, comment anchors are `Bytes` GraphQL fields holding yjs
 * relative positions: `from` uses assoc +1 (the position is bound to the
 * character after it), `to` uses assoc -1 (bound to the character before it),
 * so both ends of the quote survive concurrent edits. They travel base64
 * encoded over the GraphQL transport.
 */
import * as Y from 'yjs';

/** A comment as served by the backend (CoreCommentFields shape). */
export interface CommentView {
  id: string;
  fileId: string;
  createdBy: { id?: string | null; name?: string | null; avatar?: string | null; __typename?: string };
  created: number;
  modified: number;
  content: string;
  resolved: boolean;
  from: string;
  to: string;
  replies: Array<{
    id: string;
    createdBy: { id?: string | null; name?: string | null; avatar?: string | null; __typename?: string };
    created: number;
    modified: number;
    content: string;
    __typename?: string;
  }>;
  __typename?: string;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Encode a char offset as the base64 yjs relative position the backend
 * stores verbatim. `assoc` +1 anchors to the char after the offset, -1 to
 * the char before (matching the app bundle's createComment).
 */
export function encodeAnchor(text: Y.Text, offset: number, assoc: 1 | -1): string {
  const rel = Y.createRelativePositionFromTypeIndex(text, Math.max(0, Math.min(offset, text.length)), assoc);
  return bytesToBase64(Y.encodeRelativePosition(rel));
}

/**
 * Resolve a stored anchor (base64 relative position) to a char offset in the
 * given doc. Returns null when the position can't be integrated (yet).
 */
export function decodeAnchor(b64: string, doc: Y.Doc): number | null {
  try {
    const rel = Y.decodeRelativePosition(base64ToBytes(b64));
    const abs = Y.createAbsolutePositionFromRelativePosition(rel, doc);
    return abs ? abs.index : null;
  } catch {
    return null;
  }
}
