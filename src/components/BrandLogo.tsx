interface BrandMarkProps {
  className?: string;
  /** Optional rotation of the 15-minute quarter arc in degrees (for tactile tick animation) */
  arcRotationDeg?: number;
}

/**
 * Official "w kwadrans" geometric mark: a full circle for an hour,
 * a highlighted quarter arc for 15 minutes (one kwadrans), and a center origin point.
 */
export function BrandMark({ className = 'h-6 w-6 shrink-0', arcRotationDeg }: BrandMarkProps) {
  return (
    <svg viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <circle
        cx="32"
        cy="32"
        r="21"
        stroke="currentColor"
        strokeOpacity="0.28"
        strokeWidth="4"
      />
      <path
        d="M32 11A21 21 0 0 1 53 32"
        stroke="currentColor"
        strokeWidth="6.2"
        strokeLinecap="round"
        style={
          arcRotationDeg !== undefined
            ? {
                transformOrigin: '32px 32px',
                transform: `rotate(${arcRotationDeg}deg)`,
                transition: 'transform 520ms cubic-bezier(0.2, 0, 0, 1)',
              }
            : undefined
        }
        className={arcRotationDeg !== undefined ? 'motion-reduce:transition-none' : undefined}
      />
      <circle cx="32" cy="32" r="6.2" className="fill-[var(--color-text-strong)]" />
    </svg>
  );
}

interface BrandBadgeProps {
  size?: 'sm' | 'md' | 'lg';
  arcRotationDeg?: number;
}

export function BrandBadge({ size = 'md', arcRotationDeg }: BrandBadgeProps) {
  const box =
    size === 'sm'
      ? 'h-8 w-8 rounded-[10px]'
      : size === 'lg'
        ? 'h-14 w-14 rounded-[18px]'
        : 'h-10 w-10 rounded-[12px]';
  const mark = size === 'sm' ? 'h-5 w-5' : size === 'lg' ? 'h-9 w-9' : 'h-6 w-6';
  return (
    <span
      className={`surface-control inline-flex shrink-0 items-center justify-center bg-[var(--color-canvas)] text-[var(--color-accent-solid)] ${box}`}
      aria-hidden="true"
    >
      <BrandMark className={mark} arcRotationDeg={arcRotationDeg} />
    </span>
  );
}

interface BrandLockupProps {
  size?: 'sm' | 'md';
  showBadge?: boolean;
  asHeading?: boolean;
}

export function BrandLockup({ size = 'md', showBadge = false, asHeading = false }: BrandLockupProps) {
  const textCls =
    size === 'sm'
      ? 'text-[1rem] font-bold leading-[1.1] tracking-[-0.03em] text-[var(--color-text-strong)] whitespace-nowrap'
      : 'text-[1.1875rem] font-bold leading-[1.1] tracking-[-0.03em] text-[var(--color-text-strong)] whitespace-nowrap';

  return (
    <span className="inline-flex shrink-0 items-center gap-2">
      {showBadge ? (
        <BrandBadge size={size === 'sm' ? 'sm' : 'md'} />
      ) : (
        <BrandMark
          className={`${size === 'sm' ? 'h-5 w-5' : 'h-6 w-6'} shrink-0 text-[var(--color-accent-solid)]`}
        />
      )}
      {asHeading ? <h1 className={textCls}>w kwadrans</h1> : <span className={textCls}>w kwadrans</span>}
    </span>
  );
}
