import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // Moduły tylko dla serwera: w testach nie ma podziału na klienta i serwer
      "server-only": fileURLToPath(new URL("./test/server-only.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    env: {
      // Prawdziwy PostgreSQL z rolą aplikacji (lokalnie docker compose, w CI usługa)
      OPERATORS_DATABASE_URL:
        process.env.OPERATORS_TEST_APP_DATABASE_URL ??
        "postgresql://operators_app:operators_app@localhost:5433/monorise_operators_test",
      OPERATOR_AUTH_SECRET: "test-secret-test-secret-test-secret-0123456789",
      OPERATOR_AUTH_URL: "http://operators.localhost:3110",
      OPERATOR_TOKEN_AUDIENCE: "http://localhost:3200/core/admin/v1",
    },
  },
});
