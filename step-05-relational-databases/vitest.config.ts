import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
        plugins: [
                cloudflareTest({
                        config: true,
                        remoteBindings: false,
                        miniflare: {
                                // The local workerd binary used by Vitest supports up to 2026-12-24.
                                compatibilityDate: "2026-12-24",
                                bindings: {
                                        BETTER_AUTH_SECRET:
                                                "local-vitest-only-secret-do-not-use-in-production-2026",
                                        MIGRATION_SECRET:
                                                "local-vitest-only-migration-secret-2026",
                                        // The test harness starts a local Postgres and sets this URL.
                                        DATABASE_URL:
                                                process.env.TEST_DATABASE_URL ?? "",
                                },
                        },
                }),
        ],
        test: {
                include: ["test/**/*.test.ts"],
        },
});
