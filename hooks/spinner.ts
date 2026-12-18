import type { ClientModule } from 'claude-code';

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const FRAME_MS = 80;

// Spins on the surface's own frame clock: a redraw of the whole pane per
// frame would cost the hooks module far more.
const Spinner: ClientModule<null, number> = (_, surface) => {
  if (surface.state === undefined) {
    let frame = 0;
    surface.every(FRAME_MS, () => {
      frame = (frame + 1) % FRAMES.length;
      if (surface.isWindowFocused) surface.setState(frame);
    });
  }
  const frame = surface.isMotionReduced ? 0 : (surface.state ?? 0);

  return surface.elements.Text({
    children: FRAMES[frame] ?? '',
    color: 'yellow',
    bold: true,
  });
};

export default Spinner;
