export function ProgressRing({ value, size = 88, label }: { value: number; size?: number; label: string }) {
  const v = Math.min(1, Math.max(0, value));
  const r = 42;
  const c = 2 * Math.PI * r;
  return (
    <div className="ring" style={{ width: size, height: size }} role="img" aria-label={`${label}: ${Math.round(v * 100)}%`}>
      <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true">
        <circle cx="50" cy="50" r={r} className="ring-track" />
        <circle cx="50" cy="50" r={r} className="ring-fill" strokeDasharray={c} style={{ "--off": c * (1 - v), "--full": c } as React.CSSProperties} />
      </svg>
      <span className="ring-value">{Math.round(v * 100)}<small>%</small></span>
    </div>
  );
}
