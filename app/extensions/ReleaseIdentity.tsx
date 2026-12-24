import { BadgeCheck } from "lucide-react";
import ExtensionIcon from "@/app/ExtensionIcon";
import ui from "./release.module.css";

type Identity = {
  display_name?: string | null;
  publisher?: string | null;
  publisher_verified?: boolean | null;
  icon_url?: string | null;
  registry?: string | null;
};

export default function ReleaseIdentity({
  extension,
  id,
  version,
  label,
  sourceLabel,
}: {
  extension: Identity;
  id: string;
  version: string;
  label: string;
  sourceLabel?: string;
}) {
  const name = extension.display_name || id;
  const source = sourceLabel ?? (extension.registry === "openvsx" ? "Open VSX" : "VS Marketplace");
  return (
    <div className={ui.identity}>
      <ExtensionIcon
        size="lg"
        iconUrl={extension.icon_url}
        name={name}
        publisher={extension.publisher || id}
      />
      <div className="gr:min-w-0">
        <div className={ui.eyebrow}>{label}</div>
        <h1>
          {name} <span>{version}</span>
        </h1>
        <div className={ui.byline}>
          <span>
            {extension.publisher || "Publisher unavailable"}
            {extension.publisher_verified && (
              <BadgeCheck
                size={16}
                aria-label={
                  source === "Open VSX"
                    ? "Verified by Open VSX"
                    : "Verified publisher domain on VS Marketplace"
                }
              />
            )}
          </span>
          <span>{source}</span>
          <code>{id}</code>
        </div>
      </div>
    </div>
  );
}
