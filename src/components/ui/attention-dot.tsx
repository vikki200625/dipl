/**
 * Small "live" indicator for an attention card: an expanding ping ring behind
 * a solid, blinking dot, both coloured via the card's `--attention` variable
 * (see .attention-card / .attention-neg in globals.css).
 */
export function AttentionDot({ className = "h-2 w-2" }: { className?: string }) {
  return (
    <span className={`relative inline-flex ${className}`} aria-hidden>
      <span className={`attention-ping absolute inset-0 rounded-full ${className}`} />
      <span className={`attention-blink relative rounded-full ${className}`} />
    </span>
  );
}
