import type { AnimationEvent } from 'react';
import { useBackgroundMotion } from '@/lib/backgroundMotion';

const SPOTS = [
  { look: '-left-1/3 bg-glow-green', drift: 'animate-drift-green' },
  { look: 'left-0 bg-glow-blue', drift: 'animate-drift-blue' },
  { look: 'left-1/3 bg-glow-violet', drift: 'animate-drift-violet' },
];

/** Every copy moves as one: its clock is the document's, not the moment it was mounted. */
function shareClock(e: AnimationEvent<HTMLDivElement>) {
  for (const animation of e.currentTarget.getAnimations({ subtree: true })) animation.startTime = 0;
}

/** The light behind every page: three soft spots that drift over it. Only `transform` moves, so
 * the browser shifts finished layers and never repaints the page. At rest (turned off
 * in Settings, less motion asked for in the system, or a visual test) the spots stand along the top edge.
 *
 * A sticky bar hides what scrolls under it and still looks see-through with a copy of its own:
 * `BEHIND_GLOW` on the bar cuts the copy, as big as the window, to the bar's box. */
export function Glow() {
  const moves = useBackgroundMotion();
  return (
    <div
      aria-hidden
      onAnimationStart={shareClock}
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden in-[[role=dialog]]:hidden"
    >
      {SPOTS.map(({ look, drift }) => (
        <div
          key={drift}
          className={`absolute -top-1/2 size-full motion-reduce:animate-none ${look} ${moves ? drift : ''}`}
        />
      ))}
    </div>
  );
}

/** The classes of a sticky bar with a `Glow` inside; its place and `z` are its own. */
export const BEHIND_GLOW = 'sticky top-0 bg-bg clip-box';
