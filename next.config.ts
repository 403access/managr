import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  basePath: "/app",
  serverExternalPackages: ["better-sqlite3", "lib-fints"],
  experimental: {
    serverActions: {
      bodySizeLimit: "128mb",
    },
  },
};

export default nextConfig;
