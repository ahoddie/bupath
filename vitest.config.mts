import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@/": fileURLToPath(new URL("./", import.meta.url)),
      "server-only": fileURLToPath(new URL("./lib/engine/__tests__/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    include: ["lib/**/*.test.ts", "app/**/*.test.ts"],
    // the speed check times each request, so it runs on its own with `npm run bench`
    exclude: process.env.BENCH ? [] : ["**/benchmark.test.ts", "**/node_modules/**"],
    environment: "node",
    // tests on the real catalog plan many majors at once, so they get room while files run side by side
    testTimeout: 60_000,
    hookTimeout: 60_000,
    maxWorkers: "50%",
  },
});
