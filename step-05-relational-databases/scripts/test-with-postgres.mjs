// Runs the Vitest suite in the Workers runtime against a real local Postgres
// instance owned by this test run (never a mock). Bootstraps user-local
// Postgres binaries if they are not present yet, applies db/migrations in
// order, runs Vitest, then stops Postgres and deletes the temporary cluster.
import { spawnSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const base = join(process.env.HOME || "/home/umer", ".local");
const pgPrefix = join(base, "postgres");
const pgBin = join(pgPrefix, "usr", "lib", "postgresql", "16", "bin");
const libDir = join(pgPrefix, "usr", "lib", "x86_64-linux-gnu");

function run(command, args, options = {}) {
    const result = spawnSync(command, args, { stdio: "inherit", ...options });
    if (result.status !== 0) {
        throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
    }
}

function ensurePostgres() {
    if (existsSync(join(pgBin, "initdb"))) return;
    const pkgDir = join(base, "pg-pkgs");
    mkdirSync(pkgDir, { recursive: true });
    for (const pkg of ["postgresql-16", "postgresql-client-16", "libpq5"]) {
        run("apt-get", ["download", pkg], { cwd: pkgDir });
    }
    mkdirSync(pgPrefix, { recursive: true });
    for (const deb of ["postgresql-16_*.deb", "postgresql-client-16_*.deb", "libpq5_*.deb"]) {
        run("dpkg", ["-x", deb, pgPrefix], { cwd: pkgDir, shell: true });
    }
}

async function freePort() {
    return new Promise((resolve, reject) => {
        const server = createServer();
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            server.close(() => resolve(address.port));
        });
        server.on("error", reject);
    });
}

async function main() {
    ensurePostgres();
    const env = {
        ...process.env,
        LD_LIBRARY_PATH: `${libDir}:${process.env.LD_LIBRARY_PATH ?? ""}`,
    };
    const port = await freePort();
    const dataDir = mkdtempSync(join(tmpdir(), "learn-mcp-step05-pg-"));
    const socketDir = dataDir;
    const logFile = join(dataDir, "postgres.log");
    const pgCtl = join(pgBin, "pg_ctl");
    const psql = join(pgBin, "psql");
    const databaseUrl = `postgresql://postgres@127.0.0.1:${port}/step05_test?sslmode=disable`;

    try {
        run(join(pgBin, "initdb"), ["-D", dataDir, "-U", "postgres", "--auth=trust"], { env });
        run(pgCtl, ["-D", dataDir, "-o", `-p ${port} -k ${socketDir} -c listen_addresses=127.0.0.1`, "-l", logFile, "start"], { env });
        run(psql, ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-d", "postgres", "-c", "CREATE DATABASE step05_test"], { env });

        run(process.execPath, [join(root, "db", "migrate.mjs")], {
            env: { ...env, DATABASE_URL: databaseUrl },
        });

        const vitestBin = join(root, "node_modules", "vitest", "vitest.mjs");
        await new Promise((resolve, reject) => {
            const child = spawn(process.execPath, [vitestBin, "run"], {
                cwd: root,
                env: { ...env, TEST_DATABASE_URL: databaseUrl },
                stdio: "inherit",
            });
            child.on("exit", (code) =>
                code === 0 ? resolve() : reject(new Error(`vitest exited with ${code}`)),
            );
            child.on("error", reject);
        });
    } finally {
        try {
            run(pgCtl, ["-D", dataDir, "stop"], { env });
        } catch {
            // Cluster may already be stopped if startup failed.
        }
        rmSync(dataDir, { recursive: true, force: true });
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
