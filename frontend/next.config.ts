import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Dev and build both use --webpack flag in package.json scripts to bypass
  // the Turbopack PostCSS panic that affects this version (16.2.11).

  // Pages that were folded into other screens. Kept as redirects so old
  // links and bookmarks still land somewhere sensible.
  async redirects() {
    return [
      { source: "/vessels", destination: "/dashboard?layers=vessels,ais", permanent: true },
      { source: "/ai-analysis", destination: "/dashboard?layers=radar", permanent: true },
      { source: "/response", destination: "/incidents", permanent: true },
      { source: "/account", destination: "/settings", permanent: true },
    ];
  },
};

export default nextConfig;
