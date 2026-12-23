// A D1 quota error is often nested under a binding error. Never send
// the raw database message (which can contain a query) to the client.
export function isD1ReadLimit(error: unknown) {
  for (let depth = 0; depth < 5 && error; depth++) {
    const message = error instanceof Error ? error.message : String(error);
    if (/D1.*(?:daily row reads? limit|rows read limit|daily read limit)/i.test(message)) return true;
    error = error instanceof Error ? error.cause : undefined;
  }
  return false;
}

export function nextReadReset(now: number) {
  const reset = new Date(now);
  reset.setUTCHours(24, 0, 0, 0);
  return reset;
}
