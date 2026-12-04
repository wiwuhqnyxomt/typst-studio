import type React from 'react';
import './Badge.css';

export interface BadgeProps {
  variant?: 'ok' | 'warn' | 'danger' | 'brand' | 'default';
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  title?: string;
}

export const Badge: React.FC<BadgeProps> = ({
  variant = 'default',
  children,
  className = '',
  style,
  title,
}) => {
  return (
    <span
      className={`typst-badge typst-badge-${variant} ${className}`}
      style={style}
      title={title}
    >
      {children}
    </span>
  );
};

