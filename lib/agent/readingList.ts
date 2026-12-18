// This sandbox owns only a private list of public Abscissa investigations.
// All markup comes from the fixed catalog. No upstream claims are rendered.
export const reports = [
  {
    slug: "nx-console-18-95-0",
    name: "Nx Console 18.95.0",
    detail: "Why GuardRails blocked this release",
  },
  {
    slug: "solidity-pro",
    name: "Solidity Pro",
    detail: "Extension investigation",
  },
] as const;

export function readingList(saved: Set<string>) {
  return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent reading list · GuardRails by Abscissa</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f7f9fb;color:#112c40;font:16px/1.55 system-ui,sans-serif}
main{width:min(760px,90%);margin:auto}header,article{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:24px 0;border-bottom:1px solid #cbd7df}
header a{font-weight:720;letter-spacing:-.03em}a{color:#123d66;text-underline-offset:.2em}
h1{font-size:clamp(32px,6vw,52px);line-height:1.05;letter-spacing:-.05em;margin:10px 0}
p{margin:6px 0;color:#496073;max-width:56ch}h2{font-size:19px;margin:0}
small{display:block;margin:54px 0 12px;color:#1657a4;letter-spacing:.06em;font:600 13px monospace}
section{margin:36px 0;border-top:1px solid #cbd7df}
button{font:inherit;font-weight:600;padding:9px 15px;background:#123d66;color:#fff;border:1px solid #123d66;border-radius:7px;cursor:pointer}
header button,button.saved{background:transparent;color:#123d66}
button:hover{background:#1759b1;color:white}a:focus-visible,button:focus-visible{outline:3px solid #1760cb;outline-offset:4px}
</style></head><body><main data-agent-session="active">
<header><a href="/">GuardRails by Abscissa</a><form action="/auth/agent/logout" method="post"><button>Sign out</button></form></header>
<small>AGENT WORKSPACE</small><h1>Reading list</h1>
<p>Save public investigations for your next visit. This agent has no access to team data, private scans or billing.</p>
<section aria-label="Public investigations"><strong role="status">${saved.size} saved</strong>
${reports
  .map(
    ({
      slug,
      name,
      detail,
    }) => `<article><div><h2><a href="/research/${slug}">${name}</a></h2><p>${detail}</p></div>
<form action="/auth/agent/${saved.has(slug) ? "remove" : "save"}/${slug}" method="post"><button class="${saved.has(slug) ? "saved" : ""}" aria-label="${saved.has(slug) ? "Remove" : "Save"} ${name}">${saved.has(slug) ? "Remove" : "Save to list"}</button></form></article>`,
  )
  .join("")}
</section></main></body></html>`;
}
