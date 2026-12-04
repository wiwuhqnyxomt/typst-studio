import { THEMES } from '../lib/themes.js';
import './ThemePicker.css';

export function ThemePicker({ theme, onThemeChange }: {
  theme: string;
  onThemeChange: (theme: string) => void;
}) {
  return (
    <div className="theme-picker" aria-label="Theme">
      {THEMES.map((option) => (
        <button
          key={option.id}
          type="button"
          className={`theme-picker-option${theme === option.id ? ' is-active' : ''}`}
          aria-pressed={theme === option.id}
          onClick={() => onThemeChange(option.id)}
        >
          <span className="theme-picker-thumb" style={{ background: option.swatch[0] }}>
            <span className="theme-picker-accent" style={{ background: option.swatch[1] }} />
          </span>
          <span className="theme-picker-name">{option.name}</span>
        </button>
      ))}
    </div>
  );
}
