// Monochrome cloud glyph for the OneDrive integration (generic shape, not a brand logo).
export function OneDriveGlyph({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden>
      <path d="M9.6 8.2a5.2 5.2 0 0 1 9.3 2.3 3.9 3.9 0 0 1-.6 7.7H7.2a4.4 4.4 0 0 1-.9-8.7 5.2 5.2 0 0 1 3.3-1.3Z" fill="currentColor" opacity="0.14" />
      <path d="M9.6 8.2a5.2 5.2 0 0 1 9.3 2.3 3.9 3.9 0 0 1-.6 7.7H7.2a4.4 4.4 0 0 1-.9-8.7 5.2 5.2 0 0 1 3.3-1.3Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M6.3 9.5A4.6 4.6 0 0 1 13 6.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.55" />
    </svg>
  );
}
