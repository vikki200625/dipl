import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Allow the LAN address used for testing on other devices during development.
  allowedDevOrigins: ["192.168.0.178"],
  // pdfjs-dist resolves its worker relative to its own files at runtime;
  // bundling it breaks that ("Cannot find module .../pdf.worker.mjs").
  serverExternalPackages: ["pdfjs-dist"],
  // Ship pdf.js with the invoice-upload function: a deployed build only includes files it can see
  // being imported, and pdf.js reads parts of itself (worker, fonts, cmaps) at run time.
  outputFileTracingIncludes: {
    "/api/invoices/upload": ["./node_modules/pdfjs-dist/legacy/build/**/*", "./node_modules/pdfjs-dist/cmaps/**/*", "./node_modules/pdfjs-dist/standard_fonts/**/*"],
  },
};

export default nextConfig;
