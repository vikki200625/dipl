import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Allow the LAN address used for testing on other devices during development.
  allowedDevOrigins: ["192.168.0.178"],
  // pdfjs-dist resolves its worker relative to its own files at runtime;
  // bundling it breaks that ("Cannot find module .../pdf.worker.mjs").
  serverExternalPackages: ["pdfjs-dist"],
};

export default nextConfig;
