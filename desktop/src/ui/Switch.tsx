import './ui.css';

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      className={`mono-switch ${checked ? 'on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="mono-switch-thumb" />
    </button>
  );
}
