import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  async headers() {
    return ["/api/runs/:path*", "/auth/:path*"].map(source => ({
      source,
      headers: [{ key: "Cache-Control", value: "private, no-store" }],
    }));
  },
};

export default nextConfig;
