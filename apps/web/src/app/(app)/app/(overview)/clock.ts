// Capture the monotonic time when the server answer arrives.
export function serverClock(serverNow: string) {
  const start = Date.parse(serverNow);
  const received = performance.now();
  return () => start + Math.floor(performance.now() - received);
}
