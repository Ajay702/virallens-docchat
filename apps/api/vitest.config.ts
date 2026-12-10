import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    fileParallelism: false,
    testTimeout: 30000,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://docchat:docchat@localhost:5433/docchat_test",
      JWT_SECRET: "test-secret-test-secret-test-secret-123",
      AI_PROVIDER: "fake",
      NODE_ENV: "test",
    },
  },
});
