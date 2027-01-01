// Generates the Better Auth D1 migration SQL from src/auth.ts, so the new
// step-05 auth database can be migrated with `cf d1 migrations apply`.
// Usage: npm run db:auth-sql
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getMigrations } from "better-auth/db/migration";
import { createAuth } from "../src/auth.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
process.env.BETTER_AUTH_SECRET ||= "local-migration-only-secret-not-used-in-production";

const auth = createAuth({
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    DB: {},
});
const migrations = await getMigrations(auth.options);
const sql = await migrations.compileMigrations();
const dir = join(root, "db", "auth-migrations");
mkdirSync(dir, { recursive: true });
const file = join(dir, "0001_better_auth.sql");
writeFileSync(file, `-- Better Auth tables for D1 (generated from src/auth.ts)\n${sql}\n`);
console.log(`Wrote ${file}`);
