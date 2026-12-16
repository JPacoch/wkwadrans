export type HapticPattern = 'tick' | 'tap' | 'select' | 'success' | 'error';

const PATTERNS: Record<HapticPattern, number | number[]> = {
  tick: 4,
  tap: 8,
  select: 12,
  success: [10, 36, 14],
  error: [22, 34, 22],
};

/**
 * Lightweight, native-feeling tactile feedback on mobile browsers that support the Vibration API.
 * Silently no-ops on desktop browsers, iOS Safari (where unsupported), or when blocked.
 */
export function haptic(pattern: HapticPattern = 'tap'): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(PATTERNS[pattern]);
  } catch {
    // Ignore browser gesture-policy rejections
  }
}
