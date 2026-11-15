import { defineConfig } from "astro/config";
import react from "@astrojs/react";

export default defineConfig({
  devToolbar: { enabled: false },
  // Build each tag's page as <tag>.html, which Cloudflare serves at /<tag> with no trailing slash
  build: { format: "file" },
  integrations: [react()],
});
