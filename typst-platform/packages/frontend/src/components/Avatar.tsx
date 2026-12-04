import type React from 'react';
import './Avatar.css';

export interface AvatarProps {
  name: string;
  size?: number;
  url?: string;
  className?: string;
}

const AVATAR_COLORS = [
  '#567d46', '#8a5a2a', '#9a4a7a', '#b0433a',
  '#2f6b4f', '#6d5fa0', '#a07414', '#41708a'
];

export const Avatar: React.FC<AvatarProps> = ({
  name,
  size = 32,
  url,
  className = '',
}) => {
  if (url) {
    return (
      <img
        src={url}
        alt={name}
        className={`typst-avatar ${className}`}
        style={{ width: size, height: size, borderRadius: '50%' }}
      />
    );
  }

  const initials = (name || 'User')
    .split(/\s+/)
    .map((w) => w[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();

  let hash = 0;
  for (let i = 0; i < (name || '').length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) & 0xffffffff;
  }
  const bg = AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];

  return (
    <div
      className={`typst-avatar typst-avatar-initials ${className}`}
      style={{
        width: size,
        height: size,
        lineHeight: `${size}px`,
        fontSize: Math.round(size * 0.4),
        backgroundColor: bg,
      }}
      title={name}
    >
      {initials}
    </div>
  );
};

