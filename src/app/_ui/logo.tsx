// Inline copy of public/logo-mark.svg so the stroke follows the theme via currentColor.
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true" focusable="false" className="logo-mark">
      <path className="logo-stroke" d="M22 50V14h11a14 14 0 0 1 0 28H22" fill="none" stroke="currentColor" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      <circle className="logo-dot" cx="33" cy="28" r="4.2" fill="var(--accent)" />
    </svg>
  );
}
