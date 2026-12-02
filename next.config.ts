import type { NextConfig } from "next";
import { resolve } from "node:path";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ["sharp"],
  webpack(config) {
    config.resolve.alias = {
      ...config.resolve.alias,
      "@": resolve(process.cwd(), "src"),
    };
    return config;
  },
  experimental: {
    webpackBuildWorker: true,
  },
};

export default nextConfig;
