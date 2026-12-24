import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

export default {
  // The editor is one page made at build time, so its cache can be files and needs no R2 bucket
  ...defineCloudflareConfig({ incrementalCache: staticAssetsIncrementalCache }),
  // Not "npm run build": on Cloudflare that script starts this adapter
  buildCommand: "npx next build",
};
