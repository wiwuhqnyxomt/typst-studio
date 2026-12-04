import type React from 'react';
import { useId } from 'react';
import './Input.css';

export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label?: string;
  floating?: boolean;
  size?: 'sm' | 'md' | 'lg';
  error?: string;
  helper?: string;
}

export const Input: React.FC<InputProps> = ({
  label,
  floating = false,
  size = 'md',
  error,
  helper,
  className = '',
  id,
  ...props
}) => {
  const generatedId = useId();
  const inputId = id || generatedId;

  if (floating && label) {
    return (
      <div className={`typst-field-floating ${error ? 'has-error' : ''} ${className}`}>
        <input id={inputId} placeholder=" " {...props} />
        <label htmlFor={inputId}>{label}</label>
        {error ? <div className="typst-field-error">{error}</div> : null}
      </div>
    );
  }

  return (
    <div className={`typst-field-stacked ${error ? 'has-error' : ''} ${className}`}>
      {label ? <label htmlFor={inputId} className="typst-label">{label}</label> : null}
      <input id={inputId} className={`typst-input ${size !== 'md' ? `typst-input-${size}` : ''}`.trim()} {...props} />
      {error ? (
        <div className="typst-field-error">{error}</div>
      ) : helper ? (
        <div className="typst-field-helper">{helper}</div>
      ) : null}
    </div>
  );
};

