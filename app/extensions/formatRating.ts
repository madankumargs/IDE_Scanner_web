export function formatRating(input: unknown) {
  const rating = Number(input);
  return rating > 0 && rating <= 5 ? rating.toFixed(1) + " / 5" : null;
}
