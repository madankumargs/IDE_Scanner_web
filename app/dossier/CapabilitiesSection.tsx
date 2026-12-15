import styles from "./reportShell.module.css";
import DossierSectionHead from "@/app/dossier/DossierSectionHead";

export type CapabilityRecord = Record<string, unknown>;

export function normalizeCapabilities(
  value: unknown,
): Record<string, CapabilityRecord> {
  if (Array.isArray(value)) {
    return Object.fromEntries(
      value
        .filter(
          (item): item is CapabilityRecord =>
            Boolean(item) && typeof item === "object" && !Array.isArray(item),
        )
        .map((item, index) => [String(item.id || `capability-${index}`), item]),
    );
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, CapabilityRecord>)
    : {};
}

export default function CapabilitiesSection({
  capabilities,
}: {
  capabilities: Record<string, CapabilityRecord>;
}) {
  const entries = Object.entries(capabilities);
  const counts = entries.map(([, value]) =>
    Array.isArray(value?.evidence) ? value.evidence.length : null,
  );
  const maxCount = Math.max(1, ...counts.map((count) => count ?? 0));
  return (
    <>
      <DossierSectionHead
        eyebrow="Capabilities"
        title="What this extension can access"
        detail="Bars show the number of locations recorded for each capability. Counts alone do not indicate risk."
      />
      {entries.length ? (
        <dl className={styles.distribution}>
          {entries.map(([key], index) => {
            const count = counts[index];
            const label = key.replaceAll("_", " ");
            return (
              <div key={key}>
                <dt>{label.slice(0, 1).toUpperCase() + label.slice(1)}</dt>
                <dd>
                  {count === null ? (
                    "Detected"
                  ) : (
                    <>
                      <meter
                        aria-hidden="true"
                        min="0"
                        max={maxCount}
                        value={count}
                      />
                      <span>
                        {count} {count === 1 ? "location" : "locations"}
                      </span>
                    </>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : (
        <div className="dossierEmpty">
          <p>This scan did not record any capability families. <a href="#alerts">Findings</a> may still describe behavior. <a href="#coverage">Check scan coverage</a>.</p>
        </div>
      )}
    </>
  );
}
