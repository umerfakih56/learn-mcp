import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
    worker: {
        name: "learn-mcp-step-05",
        compatibilityDate: "2026-12-24",
        entrypoint,
        env: {
            BETTER_AUTH_SECRET: bindings.secret(),
            MIGRATION_SECRET: bindings.secret(),
            DATABASE_URL: bindings.secret(),

            DB: bindings.d1({
                // Dedicated D1 database for Better Auth (auth data only).
                id: "24c88f81-0c40-4754-bbb2-a3f3a79f4d4f",
                name: "learn-mcp-step-05-auth",
                dev: { remote: true },
            }),
        },
    },
});
