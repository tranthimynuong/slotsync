import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.SLOTSYNC_NEXT_DIST_DIR ?? ".next",
  output: "standalone",
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${process.env.INTERNAL_API_URL ?? "http://127.0.0.1:8000"}/api/v1/:path*` }];
  },
  reactStrictMode: true,
  devIndicators: false,
  webpack: (config) => {
    config.resolve.alias["@"] = path.resolve(__dirname, "src");
    return config;
  },
};

export default nextConfig;
