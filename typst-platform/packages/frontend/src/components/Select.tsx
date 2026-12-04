import type React from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { useMenuClose } from './Menu.js';
import './Controls.css';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  id?: string;
  className?: string;
  style?: React.CSSProperties;
  'aria-label'?: string;
}

export const Select: React.FC<SelectProps> = ({
  options,
  value,
  defaultValue,
  onChange,
  placeholder,
  disabled = false,
  required = false,
  name,
  id,
  className = '',
  style,
  'aria-label': ariaLabel,
}) => {
  const [open, setOpen] = useState(false);
  const [internalValue, setInternalValue] = useState(defaultValue ?? options[0]?.value ?? '');
  const currentValue = value !== undefined ? value : internalValue;
  const selectedOption = options.find((o) => o.value === currentValue);

  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});

  useMenuClose(open, () => setOpen(false), [btnRef, menuRef], { closeOnScroll: true });

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const updatePos = () => {
      const btn = btnRef.current;
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const gap = 4;
      const estHeight = Math.min(options.length * 28 + 10, 260);
      const spaceBelow = window.innerHeight - r.bottom - 8;
      const openAbove = spaceBelow < estHeight && r.top > spaceBelow;
      const minW = Math.max(r.width, 160);
      const measuredW = menuRef.current?.offsetWidth ?? minW;
      const left = Math.max(8, Math.min(r.left, window.innerWidth - Math.max(minW, measuredW) - 8));
      setMenuStyle({
        position: 'fixed',
        left,
        minWidth: minW,
        maxWidth: window.innerWidth - 16,
        maxHeight: Math.max(120, Math.min(260, openAbove ? r.top - 12 : spaceBelow)),
        overflowY: 'auto',
        zIndex: 1200,
        ...(openAbove
          ? { bottom: window.innerHeight - r.top + gap, top: 'auto' }
          : { top: r.bottom + gap, bottom: 'auto' }),
      });
    };
    updatePos();
    window.addEventListener('resize', updatePos);
    return () => window.removeEventListener('resize', updatePos);
  }, [open, options.length]);

  const handleSelect = (opt: SelectOption) => {
    if (opt.disabled) return;
    if (value === undefined) setInternalValue(opt.value);
    onChange?.(opt.value);
    setOpen(false);
  };

  return (
    <>
      {name && (
        <input
          type="text"
          name={name}
          value={currentValue}
          required={required}
          tabIndex={-1}
          aria-hidden="true"
          onChange={() => { }}
          style={{
            position: 'absolute',
            opacity: 0,
            width: 1,
            height: 1,
            pointerEvents: 'none',
          }}
        />
      )}
      <button
        ref={btnRef}
        type="button"
        id={id}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        className={`typst-select-trigger ${className}`.trim()}
        style={style}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
      >
        <span className="typst-select-value">
          {selectedOption ? selectedOption.label : (placeholder ?? '')}
        </span>
        <ChevronDown size={13} className="typst-select-chevron" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="typst-menu typst-select-menu"
            role="listbox"
            style={menuStyle}
          >
            {options.map((opt) => {
              const selected = opt.value === currentValue;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={opt.disabled}
                  className={`typst-menuitem typst-ctl-menuitem ${selected ? 'is-selected' : ''}`}
                  onClick={() => handleSelect(opt)}
                >
                  <span className="typst-menuitem-tick">
                    {selected ? <Check size={12} /> : null}
                  </span>
                  <span className="typst-menuitem-label">{opt.label}</span>
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
};
