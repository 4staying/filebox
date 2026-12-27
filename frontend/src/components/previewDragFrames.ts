// A large first pointer movement can jump directly into an iframe before
// Chrome delivers gotpointercapture. Block hit testing only for the frames
// while the pointer is down, leaving ordinary click and hover targets alone.
export function shieldFrames(panel: HTMLElement): () => void {
  const frames = Array.from(panel.querySelectorAll('iframe'), frame => {
    const previous = frame.style.pointerEvents;
    frame.style.pointerEvents = 'none';
    return { frame, previous };
  });
  return () => {
    for (const { frame, previous } of frames) frame.style.pointerEvents = previous;
  };
}
