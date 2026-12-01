import type { ReactNode } from "react";

export function OriginalLink({ url, domain = false, children }: { url?: string; domain?: boolean; children?: ReactNode }) {
  if (!url) return null;
  const label = children ?? url;
  let destination: URL;
  try {
    const value = url.trim();
    destination = new URL(domain && !value.includes("://") ? "https://" + value : value);
    if (!["https:", "http:"].includes(destination.protocol) || destination.username || destination.password || !destination.hostname.includes(".")) return label;
  } catch { return label; }
  return <a href={destination.href} target="_blank" rel="noopener noreferrer">{label}</a>;
}
