import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The speech library asks for the engine for graphics cards. Its file is bigger than Cloudflare takes (25 MiB), and
  // the models here run on the plain one
  turbopack: { resolveAlias: { "onnxruntime-web/webgpu": "onnxruntime-web/wasm" } },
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
          // Nobody may put the editor into a hidden frame and steal clicks
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
          { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self)" },
        ],
      },
    ];
  },
};

export default nextConfig;
