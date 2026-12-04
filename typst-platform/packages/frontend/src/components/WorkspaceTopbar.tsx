import React from 'react';
import './Controls.css';
import './Workspace.css';

export const WorkspaceTopbar = React.forwardRef<HTMLDivElement, {
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}>(({ className = '', style, children }, ref) => (
  <div ref={ref} className={`workspace-topbar ${className}`} style={style}>
    {children}
  </div>
));
