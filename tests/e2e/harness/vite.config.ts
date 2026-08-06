/**
 * Harness build. Deliberately NOT the application config: no TanStack Start,
 * no Nitro, no server entry — just React, Tailwind and the path alias, so a
 * single component can be mounted in a browser and tested.
 */
import { defineConfig } from "vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  root: new URL(".", import.meta.url).pathname,
  plugins: [tailwindcss(), tsConfigPaths({ projects: ["../../../tsconfig.json"] }), viteReact()],
  resolve: { alias: { "@": new URL("../../../src", import.meta.url).pathname } },
});
