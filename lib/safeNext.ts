/** Keep nested query escaping intact across OAuth cookies and email links. */
export function safeNext(value: string | null | undefined): string {
  const fallback = "/workspace";
  if (!value?.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(value)) return fallback;
  try {
    const path = decodeURIComponent(value.split(/[?#]/, 1)[0]);
    if (path.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(path)) return fallback;
    const url = new URL(value, "https://local.invalid");
    if (url.origin !== "https://local.invalid" || url.pathname.startsWith("//")) return fallback;
    return value;
  } catch {
    return fallback;
  }
}
