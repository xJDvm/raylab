import { defineConfig } from "vitest/config";

// One Vitest project per workspace package. Tests run in Node; the web
// package only tests pure helpers, so no DOM environment is needed.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "core",
          environment: "node",
          include: ["packages/core/test/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "server",
          environment: "node",
          include: ["packages/server/test/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "web",
          environment: "node",
          include: ["packages/web/test/**/*.test.ts"],
        },
      },
    ],
  },
});
