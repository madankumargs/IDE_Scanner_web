// Only resume local product pages or the exact route issued by the admin host.
export function accountDestination(value: string | null): string {
  if (!value || !/^\/(?!\/)/.test(value) || /[\\\x00-\x1f]/.test(value)) return "";
  if (isAdminStart(value)) return value;
  const url = new URL(value, "https://abscissa.dev");
  if (url.pathname.startsWith("//")) return "";
  if (/^\/(api|account)(\/|$)/i.test(url.pathname)) return "";
  return url.pathname + url.search + url.hash;
}

export function isAdminStart(path: string) {
  return /^\/api\/admin\/sso\/start\?challenge=[a-f0-9]{64}$/.test(path);
}

export function isAdminPath(path: string) {
  return isAdminStart(path) || /^\/admin(?:[/?#]|$)/.test(path);
}
