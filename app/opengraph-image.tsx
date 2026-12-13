import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const alt = "GuardRails by Abscissa — VS Code extension security";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Brand palette: cool ink, blue signal, pale blue accent.
const MUTED = "#bdcddd";

export default async function Image() {
  const [logo, packages] = await Promise.all([
    readFile(join(process.cwd(), "public/logo-transparent.png")),
    readFile(join(process.cwd(), "public/brand/package-social.jpg")),
  ]);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background: "#0a1423",
          color: "#f1f6fc",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center" }}>
            <img
              src={`data:image/png;base64,${logo.toString("base64")}`}
              width={56}
              height={58}
              alt=""
            />
            <div
              style={{
                display: "flex",
                fontSize: 36,
                fontWeight: 700,
                marginLeft: 20,
              }}
            >
              GuardRails by Abscissa
            </div>
          </div>
          <div style={{ display: "flex", fontSize: 28, color: MUTED }}>
            abscissa.dev
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 18 }}>
          <div style={{ display: "flex", flexDirection: "column", width: 535 }}>
            <div
              style={{
                display: "flex",
                fontSize: 58,
                fontWeight: 700,
                lineHeight: 1.18,
                letterSpacing: -1.5,
              }}
            >
              See what changed
            </div>
            <div
              style={{
                display: "flex",
                fontSize: 58,
                fontWeight: 700,
                lineHeight: 1.18,
                letterSpacing: -1.5,
                color: "#b9dfff",
              }}
            >
              before it runs.
            </div>
            <div
              style={{
                display: "flex",
                fontSize: 31,
                color: MUTED,
                marginTop: 26,
              }}
            >
              VS Code extension security
            </div>
          </div>

          <img src={`data:image/jpeg;base64,${packages.toString("base64")}`} width={500} height={350} alt="" style={{ borderRadius: 8 }} />
        </div>
      </div>
    ),
    { ...size }
  );
}
