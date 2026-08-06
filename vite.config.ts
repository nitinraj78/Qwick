import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import { nitro } from "nitro/vite";

/**
 * Build configuration, owned by this repository.
 *
 * This replaces `@lovable.dev/vite-tanstack-config`, which bundled the plugin
 * stack behind a single import. That was convenient and entirely opaque: the
 * previous file was six lines of comment warning you not to add the plugins
 * yourself, with no way to see or change what was actually running.
 *
 * Everything below is what that package assembled, now explicit. Plugin ORDER
 * matters and is preserved from it: tailwind and path resolution first,
 * tanstackStart before nitro (nitro builds from Start's output), react last.
 *
 * Dropped deliberately, because they only ever served the Lovable sandbox:
 * the preview asset proxy (`/__l5e/assets-v1/*`), the dev-server bridge, the
 * HMR gate, and the sandbox host/port detection.
 */
export default defineConfig({
  plugins: [
    tailwindcss(),
    tsConfigPaths({ projects: ["./tsconfig.json"] }),
    tanstackStart({
      // Route Start's server entry through src/server.ts, which normalises the
      // h3 failure mode that turns an SSR throw into an opaque JSON 500.
      server: { entry: "server" },
    }),
    // No hardcoded preset. Nitro detects the deploy target from the
    // environment — VERCEL=1 selects the vercel preset, CF_PAGES selects
    // cloudflare — and falls back to node-server locally.
    //
    // The Lovable config set cloudflare-module as a *default*, which env
    // detection could still override. Pinning it here instead broke that:
    // a Vercel build would emit a Cloudflare worker. Set NITRO_PRESET to
    // force a target explicitly.
    nitro(),
    viteReact(),
  ],
  resolve: {
    alias: { "@": new URL("./src", import.meta.url).pathname },
    // React and the TanStack packages must resolve to one copy each. Two
    // copies of React produce invalid-hook errors that look like application
    // bugs; two copies of the router silently break context.
    dedupe: [
      "react",
      "react-dom",
      "@tanstack/react-router",
      "@tanstack/react-start",
      "@tanstack/react-query",
    ],
  },
});
