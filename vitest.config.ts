import { defineConfig } from "vitest/config";
import tsConfigPaths from "vite-tsconfig-paths";

// Standalone from vite.config.ts on purpose: the Lovable TanStack config pulls
// in Nitro and the Start plugin, which a pure-logic unit run neither needs nor
// should pay for.
export default defineConfig({
  plugins: [tsConfigPaths()],
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
