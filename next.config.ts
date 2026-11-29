import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ] }, { source: "/api/:path*", headers: [
      { key: "Cache-Control", value: "private, no-store" },
    ] }];
  },
  output: "standalone",
  outputFileTracingRoot: process.cwd(),
  // The Arena live preview proxies this app under https://{port}-{sandboxId}.e2b.app.
  // Dev-server cross-origin checks must accept that host as well as localhost.
  allowedDevOrigins: ["*.e2b.app", "localhost", "127.0.0.1"],
  eslint: { ignoreDuringBuilds: true },
  // node:sqlite and pg are loaded only from server code; keep native/server
  // packages external so Next 15 standalone traces them cleanly.
  serverExternalPackages: ["node-zklib", "pg"],
};

export default nextConfig;
