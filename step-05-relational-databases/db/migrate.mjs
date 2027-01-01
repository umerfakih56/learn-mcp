// Numbered migration runner for this step's Neon database.
// Reads db/migrations/*.sql in sorted order, applies each unapplied file once
// inside a transaction, and records it in public.schema_migrations.
// Usage:
//   npm run db:migrate -- [--status] [--down 004_3nf.sql]
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const migrationsDir = join(root, "db", "migrations");

function loadEnv() {
    const devVars = join(root, ".dev.vars");
    if (!existsSync(devVars)) return;
    for (const raw of readFileSync(devVars, "utf8").split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const index = line.indexOf("=");
        if (index <= 0) continue;
        const key = line.slice(0, index).trim();
        const value = line.slice(index + 1).trim();
        if (!(key in process.env)) process.env[key] = value;
    }
}

export function splitMigration(sql) {
    const upMatch = sql.match(/-- \+migrate Up\s*\n([\s\S]*?)(?=-- \+migrate Down\s*\n|$)/);
    const downMatch = sql.match(/-- \+migrate Down\s*\n([\s\S]*)$/);
    return {
        up: (upMatch?.[1] ?? "").trim(),
        down: (downMatch?.[1] ?? "").trim(),
    };
}

export function loadMigrations() {
    return readdirSync(migrationsDir)
        .filter((name) => name.endsWith(".sql"))
        .sort()
        .map((name) => ({
            name,
            ...splitMigration(readFileSync(join(migrationsDir, name), "utf8")),
        }));
}

export function makeClient(connectionString = process.env.DATABASE_URL) {
    if (!connectionString) {
        throw new Error("DATABASE_URL is not set. Put it in .dev.vars or the environment.");
    }
    const client = new pg.Client({
        connectionString,
        // Local Postgres uses ?sslmode=disable; Neon requires TLS.
        ssl: connectionString.includes("sslmode=disable") ? false : { rejectUnauthorized: false },
    });
    // A pooled/remote connection can drop while idle; log it instead of
    // letting an unhandled 'error' event bring down the process or Worker.
    client.on("error", (error) => {
        if (error.message !== "This socket has been closed.") {
            console.error("Postgres client error:", error.message);
        }
    });
    return client;
}

async function main() {
    loadEnv();
    const args = process.argv.slice(2);
    const client = makeClient();
    await client.connect();

    try {
        await client.query(`
            CREATE TABLE IF NOT EXISTS public.schema_migrations (
                name TEXT PRIMARY KEY,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )
        `);

        const applied = new Set(
            (await client.query("SELECT name FROM public.schema_migrations"))
                .rows.map((row) => row.name),
        );
        const migrations = loadMigrations();

        if (args.includes("--status")) {
            for (const migration of migrations) {
                console.log(`${applied.has(migration.name) ? "applied" : "pending"}  ${migration.name}`);
            }
            return;
        }

        const downIndex = args.indexOf("--down");
        if (downIndex !== -1) {
            const target = args[downIndex + 1];
            if (!target) throw new Error("--down needs a migration filename");
            const toRevert = migrations
                .filter((migration) => applied.has(migration.name) && migration.name >= target)
                .reverse();
            for (const migration of toRevert) {
                if (!migration.down) throw new Error(`${migration.name} has no -- +migrate Down section`);
                await client.query("BEGIN");
                try {
                    await client.query(migration.down);
                    await client.query("DELETE FROM public.schema_migrations WHERE name = $1", [migration.name]);
                    await client.query("COMMIT");
                    console.log(`reverted ${migration.name}`);
                } catch (error) {
                    await client.query("ROLLBACK");
                    throw error;
                }
            }
            return;
        }

        for (const migration of migrations) {
            if (applied.has(migration.name)) continue;
            if (!migration.up) throw new Error(`${migration.name} has no -- +migrate Up section`);
            await client.query("BEGIN");
            try {
                await client.query(migration.up);
                await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [migration.name]);
                await client.query("COMMIT");
                console.log(`applied   ${migration.name}`);
            } catch (error) {
                await client.query("ROLLBACK");
                throw error;
            }
        }
        console.log("Migrations are up to date.");
    } finally {
        await client.end();
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    main().catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
}
