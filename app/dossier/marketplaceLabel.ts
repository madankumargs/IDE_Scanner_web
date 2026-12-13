export function marketplaceLabel(registry?: string) {
  if (registry === "openvsx") return "Open VSX";
  if (registry === "vs-marketplace") return "VS Marketplace";
  return registry;
}
