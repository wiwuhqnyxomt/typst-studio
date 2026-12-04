import type React from 'react';
import { Fragment, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, Eye, MessageCircle, Package, Pencil, Send, UserRound, X } from 'lucide-react';
import { Modal } from '../../components/Modal.js';
import { Avatar } from '../../components/Avatar.js';
import { useMenuClose } from '../../components/Menu.js';

/** The project's share links, as its manager sees them: a token per level, or nothing where the level is off. */
export interface ShareLinks {
  read?: string | null;
  review?: string | null;
  write?: string | null;
}

/** One of the owner's private packages, as this project shares it with collaborators. */
export interface SharedPackageView {
  name: string;
  latestVersion?: string | null;
  shared: boolean;
}

/** A member of the project, as its document keeps them. */
export interface ProjectMemberView {
  user?: { id?: string; name?: string | null; avatar?: string | null; email?: unknown } | null;
  canWrite?: boolean;
  canReview?: boolean;
}

/** An invitation to the project that has not been answered yet. */
export interface ProjectInvitationView {
  id: string;
  email: string;
  canWrite?: boolean;
  canReview?: boolean;
}

/** Whom the project lets in, as its manager sees them. */
export interface ProjectMembers {
  owner?: { id?: string; name?: string | null; avatar?: string | null } | null;
  members: ProjectMemberView[];
  invitations: ProjectInvitationView[];
  /** the signed-in user, for the YOU badge */
  meId?: string | null;
}

export interface ShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  projectName: string;
  showToast?: (message: string, isError?: boolean) => void;
  /** The share links as they are; null until the project is loaded, absent for whoever may not manage it. */
  shareLinks?: ShareLinks | null;
  /** Turns a level on (a link is made where there is none) or off (the link is taken back); answers with the links as they are then. */
  onShareLinksChange?: (next: { read: boolean; review: boolean; write: boolean }) => Promise<ShareLinks | null | undefined>;
  /** The owner's private packages as this project shares them (its manager's view); null when there is nothing to show. */
  sharedPackages?: SharedPackageView[] | null;
  /** Sets exactly which of the owner's packages collaborators may use in this project. */
  onSharedPackagesChange?: (names: string[]) => Promise<void>;
  /** The project's owner, members and pending invitations (its manager's view); null when there is nothing to show. */
  members?: ProjectMembers | null;
  /** Changes what a member may do; removes a member; takes back an invitation. */
  onUpdateMember?: (userId: string, access: { canWrite: boolean; canReview: boolean }) => Promise<void>;
  onRemoveMember?: (userId: string) => Promise<void>;
  onDeleteInvitation?: (id: string) => Promise<void>;
}

/** A share link per level. "Read" opens the preview for anyone; review and write open the editor, for signed-in users. */
const LINK_LEVELS = [
  { key: 'read', label: 'read-only', path: '/preview/', Icon: Eye },
  { key: 'review', label: 'review-only', path: '/project/', Icon: MessageCircle },
  { key: 'write', label: 'read-write', path: '/project/', Icon: Pencil },
] as const;
type Level = (typeof LINK_LEVELS)[number]['key'];

/** What a member or an invitee may do — the levels of an invitation, in the backend's terms. */
const ACCESS_LEVELS = [
  { id: 'read', label: 'Read', canWrite: false, canReview: false },
  { id: 'review', label: 'Review', canWrite: false, canReview: true },
  { id: 'write', label: 'Write', canWrite: true, canReview: true },
] as const;
type AccessLevel = (typeof ACCESS_LEVELS)[number]['id'];
const accessOf = (who: { canWrite?: boolean; canReview?: boolean }): AccessLevel => (who.canWrite ? 'write' : who.canReview ? 'review' : 'read');
const ACCESS_LABEL: Record<AccessLevel, string> = { read: 'Read', review: 'Review', write: 'Write' };

const badge: React.CSSProperties = {
  display: 'inline-block',
  padding: '1px 6px',
  borderRadius: 4,
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: 0.02,
  lineHeight: '16px',
  verticalAlign: 'middle',
};

/** A member's access, as a picker — the same menu as the invitation's role. */
const MemberAccessPicker: React.FC<{ level: AccessLevel; disabled?: boolean; onChange: (level: AccessLevel) => void }> = ({ level, disabled, onChange }) => {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useMenuClose(open, () => setOpen(false), [buttonRef, menuRef]);
  return (
    <div className="typst-menu-anchor">
      <button
        ref={buttonRef}
        type="button"
        className="typst-ctl typst-ctl-boxed"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        title="What the member may do"
        aria-haspopup="menu"
        aria-expanded={open}
        style={{ height: 30, gap: 6, padding: '0 10px', fontSize: 12.5, color: 'var(--action-primary)' }}
      >
        <span>{ACCESS_LABEL[level]}</span>
        <ChevronDown size={12} />
      </button>
      {open && (
        <div ref={menuRef} className="typst-menu" role="menu" aria-label="What the member may do">
          {ACCESS_LEVELS.map((l) => (
            <button
              key={l.id}
              type="button"
              role="menuitem"
              className="typst-menuitem typst-ctl-menuitem"
              onClick={() => {
                setOpen(false);
                onChange(l.id);
              }}
            >
              <span className="typst-menuitem-tick">{level === l.id && <Check size={13} />}</span>
              <span className="typst-menuitem-label">{l.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

const copyText = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};

// Every row of the dialog, whether a button that creates a link or the link row that replaces
// it: one height and one line-height, so that nothing around moves when a row changes state.
// (A <button> brings its own line-height and padding; left alone, the row jumps on the swap.)
const box: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  minWidth: 0,
  height: 38,
  padding: '0 12px',
  boxSizing: 'border-box',
  lineHeight: '20px',
  border: '1px solid var(--border-secondary)',
  borderRadius: 8,
  background: 'var(--layer-1)',
  color: 'var(--text-primary)',
  fontSize: 13.5,
  fontFamily: 'inherit',
  textAlign: 'left',
};

const iconButton: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 28,
  height: 28,
  border: 0,
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--text-secondary)',
  cursor: 'pointer',
  padding: 0,
  flex: 'none',
};

export const ShareModal: React.FC<ShareModalProps> = ({
  isOpen,
  onClose,
  projectId,
  projectName,
  showToast,
  shareLinks,
  onShareLinksChange,
  sharedPackages,
  onSharedPackagesChange,
  members,
  onUpdateMember,
  onRemoveMember,
  onDeleteInvitation,
}) => {
  const [copiedLevel, setCopiedLevel] = useState<Level | null>(null);
  const [changingLink, setChangingLink] = useState<Level | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [role, setRole] = useState<AccessLevel>('read');
  const [inviting, setInviting] = useState(false);
  const [changingMember, setChangingMember] = useState(false);
  const [roleMenuOpen, setRoleMenuOpen] = useState(false);
  const [changingPackages, setChangingPackages] = useState(false);
  const roleBtnRef = useRef<HTMLButtonElement>(null);
  const roleMenuRef = useRef<HTMLDivElement>(null);
  useMenuClose(roleMenuOpen, () => setRoleMenuOpen(false), [roleBtnRef, roleMenuRef]);
  const roleLabel = ACCESS_LABEL[role];

  if (!isOpen) return null;

  const linkFor = (level: Level) => {
    const token = shareLinks?.[level];
    return token ? `${window.location.origin}${LINK_LEVELS.find((l) => l.key === level)!.path}${token}` : null;
  };

  const setShareLink = async (level: Level, on: boolean) => {
    if (!onShareLinksChange) return;
    setChangingLink(level);
    try {
      await onShareLinksChange({
        read: level === 'read' ? on : Boolean(shareLinks?.read),
        review: level === 'review' ? on : Boolean(shareLinks?.review),
        write: level === 'write' ? on : Boolean(shareLinks?.write),
      });
    } catch (err) {
      showToast?.(err instanceof Error ? err.message : 'The link could not be changed.', true);
    }
    setChangingLink(null);
  };

  const copyShareLink = async (level: Level) => {
    const link = linkFor(level);
    if (!link) return;
    await copyText(link);
    setCopiedLevel(level);
    showToast?.('Link copied to clipboard!');
    setTimeout(() => setCopiedLevel((current) => (current === level ? null : current)), 2000);
  };

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setInviting(true);

    try {
      const res = await fetch('/v1/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationName: 'InviteProjectMember',
          query: `
            mutation InviteProjectMember($projectId: ID!, $email: String!, $canWrite: Boolean!, $canReview: Boolean!) {
              inviteProjectMember(projectId: $projectId, email: $email, canWrite: $canWrite, canReview: $canReview) {
                id
                email
              }
            }
          `,
          variables: {
            projectId,
            email: inviteEmail.trim(),
            canWrite: ACCESS_LEVELS.find((r) => r.id === role)!.canWrite,
            canReview: ACCESS_LEVELS.find((r) => r.id === role)!.canReview,
          },
        }),
      });
      const data = await res.json();
      if (data.errors?.length) {
        showToast?.(data.errors[0]?.message || 'Could not send the invitation.', true);
      } else {
        showToast?.(`Invitation sent to ${inviteEmail.trim()}!`);
        setInviteEmail('');
      }
    } catch (err: any) {
      showToast?.(err.message || 'Could not send the invitation.', true);
    } finally {
      setInviting(false);
    }
  };

  // which of the owner's packages collaborators may use here: exactly the ones named
  const sharePackages = async (names: string[]) => {
    if (!onSharedPackagesChange) return;
    setChangingPackages(true);
    try {
      await onSharedPackagesChange(names);
    } catch (err) {
      showToast?.(err instanceof Error ? err.message : 'The packages could not be changed.', true);
    }
    setChangingPackages(false);
  };
  const memberChange = async (change: () => Promise<void>, failure: string) => {
    setChangingMember(true);
    try {
      await change();
    } catch (err) {
      showToast?.(err instanceof Error ? err.message : failure, true);
    }
    setChangingMember(false);
  };
  const sharedNames = (sharedPackages ?? []).filter((p) => p.shared).map((p) => p.name);
  const togglePackage = (name: string) =>
    sharePackages(sharedNames.includes(name) ? sharedNames.filter((n) => n !== name) : [...sharedNames, name]);

  const hairline = { height: 1, background: 'var(--border-secondary)', margin: '14px 0 12px' };
  const sectionTitle: React.CSSProperties = { fontSize: 14.5, fontWeight: 600, lineHeight: '20px', margin: '0 0 4px', color: 'var(--text-primary)' };
  const blurb: React.CSSProperties = { fontSize: 13, lineHeight: 1.45, color: 'var(--text-secondary)', margin: '0 0 8px' };

  return (
    <Modal open={isOpen} onClose={onClose} title={`Share ‘${projectName}’`} width={540}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {/* 1. Share links */}
        <h3 style={sectionTitle}>Create a share link</h3>
        <p style={blurb}>
          Everyone with a share link can join your project, view the files within, and download PDFs. You can create links that
          let others comment on or write in your project.
        </p>
        {shareLinks != null && onShareLinksChange ? (
          LINK_LEVELS.map(({ key, label, path: _path, Icon }) => {
            const token = shareLinks[key];
            const link = linkFor(key);
            const busy = changingLink === key;
            return token && link ? (
              <div key={key} style={{ ...box, gap: 8 }} title={link}>
                <Icon size={16} style={{ color: 'var(--text-secondary)', flex: 'none' }} />
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--monospace)', fontSize: 12.5, lineHeight: '20px' }}>
                  {link}
                </span>
                <button
                  type="button"
                  style={{ ...iconButton, opacity: busy ? 0.5 : 1 }}
                  title="Copy link"
                  aria-label="Copy link"
                  onClick={() => void copyShareLink(key)}
                >
                  {copiedLevel === key ? <Check size={15} /> : <Copy size={15} />}
                </button>
                <button
                  type="button"
                  style={{ ...iconButton, opacity: busy ? 0.5 : 1 }}
                  title={`Revoke ${label} link`}
                  aria-label={`Revoke ${label} link`}
                  disabled={busy}
                  onClick={() => void setShareLink(key, false)}
                >
                  <X size={15} />
                </button>
              </div>
            ) : (
              <button
                key={key}
                type="button"
                style={{ ...box, cursor: busy ? 'default' : 'pointer' }}
                disabled={busy}
                title={`Create ${label} link${key === 'read' ? '' : ' — for signed-in users'}`}
                onClick={() => void setShareLink(key, true)}
              >
                <Icon size={16} style={{ color: 'var(--text-secondary)', flex: 'none' }} />
                <span>Create {label} link</span>
              </button>
            );
          })
        ) : (
          <p style={{ ...blurb, marginBottom: 0 }}>Only the project's owner can create share links.</p>
        )}

        <div style={hairline} />

        {/* 2. Share via email */}
        <h3 style={sectionTitle}>Share via email</h3>
        <p style={blurb}>Invite new members to this project by email. Email invites are private and secure.</p>
        <form onSubmit={handleInvite} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            type="email"
            value={inviteEmail}
            onChange={(e) => setInviteEmail(e.target.value)}
            placeholder="Email"
            required
            style={{
              flex: 1,
              minWidth: 0,
              height: 36,
              padding: '0 12px',
              fontSize: 13,
              borderRadius: 8,
              border: '1px solid var(--border-secondary)',
              background: 'var(--layer-1)',
              color: 'var(--text-primary)',
              boxSizing: 'border-box',
            }}
          />
          <div className="typst-menu-anchor">
            <button
              ref={roleBtnRef}
              type="button"
              className="typst-ctl typst-ctl-boxed"
              onClick={() => setRoleMenuOpen((open) => !open)}
              title="What the invitee may do"
              aria-haspopup="menu"
              aria-expanded={roleMenuOpen}
              style={{ height: 36, gap: 6, padding: '0 12px', boxSizing: 'border-box', fontSize: 13 }}
            >
              <span>{roleLabel}</span>
              <ChevronDown size={13} style={{ color: 'var(--text-secondary)' }} />
            </button>
            {roleMenuOpen && (
              <div ref={roleMenuRef} className="typst-menu" role="menu" aria-label="What the invitee may do">
                {ACCESS_LEVELS.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    role="menuitem"
                    className="typst-menuitem typst-ctl-menuitem"
                    onClick={() => {
                      setRoleMenuOpen(false);
                      setRole(r.id);
                    }}
                  >
                    <span className="typst-menuitem-tick">{role === r.id && <Check size={13} />}</span>
                    <span className="typst-menuitem-label">{r.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="submit"
            className="typst-ctl typst-ctl-boxed"
            disabled={inviting || !inviteEmail.trim()}
            title="Send invitation"
            aria-label="Send invitation"
            style={{ height: 36, width: 40, justifyContent: 'center' }}
          >
            <Send size={15} />
          </button>
        </form>

        {members != null && (onUpdateMember || onRemoveMember || onDeleteInvitation) && (
          <>
            <div style={hairline} />
            {/* 3. Manage project members */}
            <h3 style={sectionTitle}>Manage project members</h3>
            <p style={blurb}>Members can always access this project, even if the share link they used to join is revoked</p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto auto', columnGap: 12, rowGap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 13, fontWeight: 600, textAlign: 'center' }}>Name</span>
              <span style={{ fontSize: 13, fontWeight: 600, textAlign: 'center' }}>Access</span>
              <span />
              {members.owner && (
                <>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <Avatar name={members.owner.name || 'Owner'} size={28} url={members.owner.avatar ?? undefined} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{members.owner.name || 'Owner'}</span>
                    {members.meId && members.owner.id === members.meId && <span style={{ ...badge, background: 'var(--action-primary)', color: '#fff' }}>YOU</span>}
                  </span>
                  <span style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>Owner</span>
                  <span />
                </>
              )}
              {members.members.map((m) => {
                const id = m.user?.id;
                if (!id) return null;
                const name = m.user?.name || (typeof m.user?.email === 'string' ? m.user.email : '');
                return (
                  <Fragment key={id}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      <Avatar name={name || 'Member'} size={28} url={m.user?.avatar ?? undefined} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name || 'Member'}</span>
                    </span>
                    <span style={{ textAlign: 'center' }}>
                      {onUpdateMember ? (
                        <MemberAccessPicker
                          level={accessOf(m)}
                          disabled={changingMember}
                          onChange={(level) =>
                            void memberChange(
                              () => onUpdateMember(id, { canWrite: level === 'write', canReview: level !== 'read' }),
                              'The member could not be changed.',
                            )
                          }
                        />
                      ) : (
                        ACCESS_LABEL[accessOf(m)]
                      )}
                    </span>
                    <span>
                      {onRemoveMember && (
                        <button
                          type="button"
                          style={iconButton}
                          disabled={changingMember}
                          title="Remove from project"
                          aria-label="Remove from project"
                          onClick={() => void memberChange(() => onRemoveMember(id), 'The member could not be removed.')}
                        >
                          <X size={15} />
                        </button>
                      )}
                    </span>
                  </Fragment>
                );
              })}
              {members.invitations.map((inv) => (
                <Fragment key={inv.id}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span className="typst-avatar" style={{ width: 28, height: 28, background: 'var(--layer-2)', color: 'var(--text-secondary)' }} title="Invited">
                      <UserRound size={16} />
                    </span>
                    <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <span style={{ fontStyle: 'italic', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{inv.email}</span>
                      <span style={{ ...badge, alignSelf: 'flex-start', background: 'var(--layer-2)', color: 'var(--text-secondary)', letterSpacing: 0.06 }}>INVITED</span>
                    </span>
                  </span>
                  <span style={{ textAlign: 'center', color: 'var(--text-secondary)', fontStyle: 'italic' }}>{ACCESS_LABEL[accessOf(inv)]}</span>
                  <span>
                    {onDeleteInvitation && (
                      <button
                        type="button"
                        style={iconButton}
                        disabled={changingMember}
                        title="Take back the invitation"
                        aria-label="Take back the invitation"
                        onClick={() => void memberChange(() => onDeleteInvitation(inv.id), 'The invitation could not be taken back.')}
                      >
                        <X size={15} />
                      </button>
                    )}
                  </span>
                </Fragment>
              ))}
            </div>
          </>
        )}

        {sharedPackages != null && onSharedPackagesChange && sharedPackages.length > 0 && (
          <>
            <div style={hairline} />
            {/* 4. Shared private packages */}
            <h3 style={sectionTitle}>Shared private packages</h3>
            <p style={blurb}>Choose which of your private packages your collaborators can use in this project.</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {sharedPackages.map((pkg) => {
                const on = sharedNames.includes(pkg.name);
                return (
                  <button
                    key={pkg.name}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    disabled={changingPackages}
                    style={{ ...box, cursor: changingPackages ? 'default' : 'pointer', gap: 12 }}
                    title={on ? `Collaborators may use ${pkg.name} here — click to stop sharing it` : `Share ${pkg.name} with collaborators`}
                    onClick={() => void togglePackage(pkg.name)}
                  >
                    <Package size={18} style={{ color: 'var(--text-secondary)', flex: 'none' }} />
                    <span style={{ fontWeight: 500 }}>{pkg.name}</span>
                    {pkg.latestVersion && (
                      <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
                        Latest version: <span style={{ fontFamily: 'var(--monospace)', fontSize: 12 }}>{pkg.latestVersion}</span>
                      </span>
                    )}
                    <span style={{ flex: 1 }} />
                    <span
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 4,
                        boxSizing: 'border-box',
                        flex: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        border: on ? 'none' : '1.5px solid var(--border-secondary)',
                        background: on ? 'var(--action-primary)' : 'transparent',
                        color: '#fff',
                      }}
                    >
                      {on && <Check size={13} />}
                    </span>
                  </button>
                );
              })}
            </div>
            <p style={{ ...blurb, textAlign: 'center', margin: '6px 0 0' }}>
              Share{' '}
              <a
                href="#share-all"
                style={{ color: 'var(--action-primary)' }}
                onClick={(e) => {
                  e.preventDefault();
                  void sharePackages(sharedPackages.map((p) => p.name));
                }}
              >
                all
              </a>
              ,{' '}
              <a
                href="#share-none"
                style={{ color: 'var(--action-primary)' }}
                onClick={(e) => {
                  e.preventDefault();
                  void sharePackages([]);
                }}
              >
                none
              </a>
              .
            </p>
          </>
        )}
      </div>
    </Modal>
  );
};

export default ShareModal;
