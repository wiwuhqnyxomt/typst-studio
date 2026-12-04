/**
 * Collaborator presence helpers shared by the topbar badges and the
 * remote-cursor overlays, so a peer has the same color everywhere.
 */

export interface PeerPresence {
  peerId: string;
  uid: string;
  name: string;
  activeFile: string;
  presenting: boolean;
}

const PEER_COLORS = [
  '#567d46',
  '#c94f4f',
  '#7a5fd0',
  '#3f9d55',
  '#d08a2d',
  '#c94396',
  '#4a7dd0',
  '#8a8a30',
];

/** Deterministic per-user color so a peer looks the same in every session. */
export function peerColor(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return PEER_COLORS[hash % PEER_COLORS.length];
}

/** First initial(s) for the avatar badge, e.g. "Jane Doe" -> "JD". */
export function peerInitials(name: string): string {
  const parts = (name || '?').trim().split(/\s+/);
  const initials = parts.slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('');
  return initials || '?';
}

export interface PeerBadge {
  uid: string;
  name: string;
  color: string;
  initials: string;
  presenting: boolean;
  /** How many sessions (tabs/windows) of this user are connected. */
  sessions: number;
  /** The file their most recent session is editing. */
  activeFile: string;
}

/** Collapse raw presence entries into one badge per user, like typst.app. */
export function groupPeers(peers: PeerPresence[]): PeerBadge[] {
  const byUid = new Map<string, PeerBadge>();
  for (const peer of peers) {
    const key = peer.uid || peer.peerId;
    const existing = byUid.get(key);
    if (existing) {
      existing.sessions += 1;
      if (peer.presenting) existing.presenting = true;
    } else {
      byUid.set(key, {
        uid: key,
        name: peer.name || 'Guest',
        color: peerColor(key),
        initials: peerInitials(peer.name),
        presenting: peer.presenting,
        sessions: 1,
        activeFile: peer.activeFile,
      });
    }
  }
  return [...byUid.values()];
}
