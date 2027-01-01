const corrections = new Map([[
  "02dbeb9d-d7a9-4dac-b9fa-52358078e54b",
  {
    scan_id: "02dbeb9d-d7a9-4dac-b9fa-52358078e54b",
    extension_id: "redhat.fabric8-analytics",
    version: "1.1.0",
    artifact_sha256: "ea3c3cb87b89be1e0cebf198a743be5b89882b7f2c2bb1269ec1423815e57a41",
    state: "corrected",
    public_note: "GuardRails withdrew the confirmed-malware classification for this scan. The dependency advisory matched a reserved npm security placeholder.",
    reference_url: "/research/redhat-fabric8-analytics-false-positive",
    revision: 1,
    updated_at: "2026-10-01T00:00:00Z",
  },
]]);

export function publishedReportCorrection(scanId: string) {
  return corrections.get(scanId) || null;
}

export function publishedReportCorrections() {
  return [...corrections.values()];
}
