import type { ClientModule } from 'claude-code';

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const FRAME_MS = 80;

// Spins on the surface's own frame clock: a redraw of the whole pane per
// frame would cost the hooks module far more.
const Spinner: ClientModule<null, number> = (_, surface) => {
  // The first call sets the state, so no later call starts a second clock.
  if (surface.state === undefined) {
    // Spins unfocused too: the pane is often watched from another window.
    surface.every(FRAME_MS, () =>
      surface.setState(((surface.state ?? 0) + 1) % FRAMES.length),
    );
    surface.setState(0);
  }
  const frame = surface.isMotionReduced ? 0 : (surface.state ?? 0);

  return surface.elements.Text({
    children: FRAMES[frame] ?? '',
    color: 'yellow',
    bold: true,
  });
};

export default Spinner;
