import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Allow the LAN address used for testing on other devices during development.
  allowedDevOrigins: ["192.168.0.178"],
};

export default nextConfig;
