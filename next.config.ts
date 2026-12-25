import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The export routes name this folder, and finished videos have no place in a server build
  outputFileTracingExcludes: { "/*": ["./exports/**", "./public/**"] },
  // Cross-origin isolation unlocks multi-threaded WASM for AI matting. "credentialless"
  // still lets the page load the ONNX Runtime CDN and model files without extra headers.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "credentialless" },
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
