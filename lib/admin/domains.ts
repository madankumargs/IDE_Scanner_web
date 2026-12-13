export const ADMIN_HOST = "admin.abscissa.dev";
export const PRODUCT_ORIGIN = "https://abscissa.dev";
export const ADMIN_ORIGIN = "https://" + ADMIN_HOST;

export function requestHost(request: Request) {
  try {
    return new URL("https://" + (request.headers.get("host") || new URL(request.url).host)).hostname;
  } catch { return ""; }
}

const isDashboard = (path: string) =>
  /^\/(users|traffic|engagements|jobs|content|mcp|providers|llm|security|operations)(\/|$)/.test(path);

// Keep the browser on the canonical host. Only the internal Next request
// needs the app directory prefix. Never forward staging requests to production.
export function adminHostRedirect(request: Request): URL | null {
  const url = new URL(request.url);
  const host = url.hostname;
  if (host !== ADMIN_HOST && host !== "abscissa.dev") return null;
  const path = url.pathname;
  if (/^\/admin(\/|$)/.test(path)) {
    const target = new URL(ADMIN_ORIGIN);
    const section = path.slice(6);
    target.pathname = isDashboard(section) ? section : "/";
    target.search = url.search;
    return target;
  }
  if (host !== ADMIN_HOST || path === "/" || isDashboard(path) ||
    path.startsWith("/api/admin/") || path.startsWith("/_next/") ||
    ["/api/auth/session", "/api/auth/logout", "/favicon.ico", "/icon", "/apple-icon"].includes(path)) return null;
  const product = new URL(PRODUCT_ORIGIN);
  product.pathname = path;
  product.search = url.search;
  return product;
}

export function adminPageRequest(request: Request) {
  const url = new URL(request.url);
  if (url.hostname !== ADMIN_HOST || (url.pathname !== "/" && !isDashboard(url.pathname))) return request;
  url.pathname = url.pathname === "/" ? "/admin" : "/admin" + url.pathname;
  const internal = new Request(url.toString(), request);
  internal.headers.set("host", ADMIN_HOST);
  return internal;
}

export function adminPageLink(section = "") {
  const preview = process.env.NEXT_PUBLIC_SITE_URL === "https://testui.abscissa.dev" || process.env.NODE_ENV !== "production";
  return (preview ? "/admin" : "") + (section ? "/" + section : preview ? "" : "/");
}
