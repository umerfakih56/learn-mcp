import {
        McpServer,
} from "@modelcontextprotocol/server";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth } from "./auth";
import { getMigrations } from "better-auth/db/migration";
import { requireMcpAuth } from "@better-auth/mcp";
import { handleAuthPage } from "./auth-pages";
import {
        anomalyQueries,
        businessQuestionNames,
        businessQuestions,
        comparisonNames,
        comparisonQueries,
        describeSchemaSql,
        queryAsOrg,
        type BusinessQuestion,
        type ComparisonName,
} from "./db";

type AuthAdapter = Awaited<
        ReturnType<typeof createAuth>["$context"]
>["adapter"];

const cellSchema = z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.null(),
]);
const rowSchema = z.record(z.string(), cellSchema);

const describeSchemaOutputSchema = z.object({
        tables: z.array(z.object({
                schema: z.string(),
                name: z.string(),
                columns: z.array(z.object({
                        name: z.string(),
                        type: z.string(),
                        nullable: z.boolean(),
                        primaryKey: z.boolean(),
                        references: z.string().nullable(),
                })),
                primaryKey: z.array(z.string()),
                foreignKeys: z.array(z.object({
                        column: z.string(),
                        references: z.string(),
                })),
        })),
        tableCount: z.number().int(),
});

const answerQuestionInputSchema = z.object({
        question: z.enum(businessQuestionNames)
                .describe("The named business question to answer. Only these fixed questions are allowed; the server never runs model-written SQL."),
});

const answerQuestionOutputSchema = z.object({
        question: z.string(),
        description: z.string(),
        rows: z.array(rowSchema),
        rowCount: z.number().int(),
});

const compareDesignsInputSchema = z.object({
        question: z.enum(comparisonNames)
                .describe("The question to run against both the flat spreadsheet and the normalized 3NF tables."),
});

const compareDesignsOutputSchema = z.object({
        question: z.string(),
        flat: z.array(rowSchema),
        normalized: z.array(rowSchema),
        revenueDifference: z.number().nullable(),
        anomalies: z.array(z.object({
                kind: z.string(),
                detail: z.string(),
        })),
        explanation: z.string(),
});

type SchemaRow = {
        schema: string;
        table: string;
        column: string;
        type: string;
        nullable: boolean;
        primaryKey: boolean;
        references: string | null;
};

function summarizeRevenue(rows: Record<string, unknown>[]): number | null {
        const revenues = rows
                .map((row) => row.revenue)
                .filter((value): value is number => typeof value === "number");
        if (revenues.length === 0) return null;
        return Math.round(revenues.reduce((sum, value) => sum + value, 0) * 100) / 100;
}

function createServer(
        env: Env,
        identity: { userId: string; organizationId: string },
        adapter: AuthAdapter,
) {
        const orgId = identity.organizationId;
        const databaseUrl = (env as Env & { DATABASE_URL?: string }).DATABASE_URL;

        const server = new McpServer({
                name: "learn-mcp-step-05",
                version: "1.0.0",
        });

        function errorResult(message: string) {
                return {
                        isError: true as const,
                        content: [{ type: "text" as const, text: message }],
                };
        }

        server.registerTool(
                "list_company_members",
                {
                        title: "List company members",
                        description: "List members of the active company. Only company owners and admins can use this tool.",
                        inputSchema: {},
                        outputSchema: z.object({
                                members: z.array(z.object({
                                        userId: z.string(),
                                        name: z.string(),
                                        email: z.string(),
                                        role: z.string(),
                                })),
                                count: z.number().int(),
                        }),
                        annotations: {
                                readOnlyHint: true,
                                destructiveHint: false,
                                idempotentHint: true,
                                openWorldHint: false,
                        },
                },
                async () => {
                        try {
                                const membership = await adapter.findOne<{ role: string }>({
                                        model: "member",
                                        where: [
                                                { field: "organizationId", value: orgId },
                                                { field: "userId", value: identity.userId },
                                        ],
                                });

                                const roles = (membership?.role ?? "")
                                        .split(",")
                                        .map((role) => role.trim());

                                if (!membership || !roles.some((role) =>
                                        ["owner", "admin"].includes(role)
                                )) {
                                        return errorResult("Forbidden: only company owners and admins can list members.");
                                }

                                const records = await adapter.findMany<{
                                        userId: string;
                                        role: string;
                                }>({
                                        model: "member",
                                        where: [
                                                { field: "organizationId", value: orgId },
                                        ],
                                        limit: 100,
                                });

                                const members = await Promise.all(
                                        records.map(async (record) => {
                                                const user = await adapter.findOne<{
                                                        id: string;
                                                        name: string;
                                                        email: string;
                                                }>({
                                                        model: "user",
                                                        where: [{ field: "id", value: record.userId }],
                                                        select: ["id", "name", "email"],
                                                });

                                                if (!user) return null;
                                                return {
                                                        userId: user.id,
                                                        name: user.name,
                                                        email: user.email,
                                                        role: record.role,
                                                };
                                        }),
                                );

                                const result = members.filter(
                                        (member): member is NonNullable<typeof member> =>
                                                member !== null,
                                );

                                return {
                                        content: [{
                                                type: "text" as const,
                                                text: `Found ${result.length} company member(s).`,
                                        }],
                                        structuredContent: {
                                                members: result,
                                                count: result.length,
                                        },
                                };
                        } catch {
                                return errorResult("Could not list company members. Please try again.");
                        }
                },
        );

        server.registerTool(
                "describe_schema",
                {
                        title: "Describe the sales schema",
                        description: "Use this tool when the user asks to explain the database design, tables, columns, keys or how the flat spreadsheet was normalized. Returns columns and keys only, with no sample rows.",
                        inputSchema: {},
                        outputSchema: describeSchemaOutputSchema,
                        annotations: {
                                readOnlyHint: true,
                                destructiveHint: false,
                                idempotentHint: true,
                                openWorldHint: false,
                        },
                },
                async () => {
                        if (!databaseUrl) {
                                return errorResult("The sales database is not configured. Set DATABASE_URL as a Worker secret and in .dev.vars for local runs.");
                        }
                        try {
                                const rows = await queryAsOrg<SchemaRow>(
                                        databaseUrl,
                                        orgId,
                                        describeSchemaSql,
                                );

                                const byTable = new Map<string, {
                                        schema: string;
                                        name: string;
                                        columns: {
                                                name: string;
                                                type: string;
                                                nullable: boolean;
                                                primaryKey: boolean;
                                                references: string | null;
                                        }[];
                                        primaryKey: string[];
                                        foreignKeys: { column: string; references: string }[];
                                }>();

                                for (const row of rows) {
                                        const key = `${row.schema}.${row.table}`;
                                        let table = byTable.get(key);
                                        if (!table) {
                                                table = {
                                                        schema: row.schema,
                                                        name: row.table,
                                                        columns: [],
                                                        primaryKey: [],
                                                        foreignKeys: [],
                                                };
                                                byTable.set(key, table);
                                        }
                                        table.columns.push({
                                                name: row.column,
                                                type: row.type,
                                                nullable: row.nullable,
                                                primaryKey: row.primaryKey,
                                                references: row.references,
                                        });
                                        if (row.primaryKey) table.primaryKey.push(row.column);
                                        if (row.references) {
                                                table.foreignKeys.push({
                                                        column: row.column,
                                                        references: row.references,
                                                });
                                        }
                                }

                                const tables = [...byTable.values()].map((table) => ({
                                        ...table,
                                        columns: table.columns.sort((a, b) =>
                                                a.name.localeCompare(b.name)),
                                        primaryKey: table.primaryKey.sort(),
                                        foreignKeys: table.foreignKeys.sort((a, b) =>
                                                a.column.localeCompare(b.column)),
                                }));

                                return {
                                        content: [{
                                                type: "text" as const,
                                                text: `Found ${tables.length} table(s): ${tables.map((t) => `${t.schema}.${t.name}`).join(", ")}. Each business table includes org_id in its keys so no row can point at another company's data.`,
                                        }],
                                        structuredContent: { tables, tableCount: tables.length },
                                };
                        } catch (error) {
                                console.error("describe_schema failed:", error instanceof Error ? error.message : "unknown error");
                                return errorResult("Could not read the schema from the sales database. Please try again.");
                        }
                },
        );

        server.registerTool(
                "answer_business_question",
                {
                        title: "Answer a business question from sales data",
                        description: "Use this tool when the user asks about sales, revenue, products, customers, categories or orders. Choose one of the named questions; every question runs a fixed, parameterized, read-only query scoped to the signed-in user's company.",
                        inputSchema: answerQuestionInputSchema,
                        outputSchema: answerQuestionOutputSchema,
                        annotations: {
                                readOnlyHint: true,
                                destructiveHint: false,
                                idempotentHint: true,
                                openWorldHint: false,
                        },
                },
                async ({ question }) => {
                        if (!databaseUrl) {
                                return errorResult("The sales database is not configured. Set DATABASE_URL as a Worker secret and in .dev.vars for local runs.");
                        }
                        const selected = businessQuestions[question as BusinessQuestion];
                        try {
                                const rows = await queryAsOrg<Record<string, unknown>>(
                                        databaseUrl,
                                        orgId,
                                        selected.sql,
                                );
                                const summary = rows.length
                                        ? `${selected.description} Returned ${rows.length} row(s) from your company's sales data.`
                                        : `${selected.description} No rows found for your company yet.`;
                                return {
                                        content: [{ type: "text" as const, text: summary }],
                                        structuredContent: {
                                                question,
                                                description: selected.description,
                                                rows,
                                                rowCount: rows.length,
                                        },
                                };
                        } catch (error) {
                                console.error("answer_business_question failed:", question, error instanceof Error ? error.message : "unknown error");
                                return errorResult("Could not answer this question from the sales database. Please try again.");
                        }
                },
        );

        server.registerTool(
                "compare_designs",
                {
                        title: "Compare flat and normalized designs",
                        description: "Use this tool when the user asks why normalization matters, why the old spreadsheet gave conflicting answers, or how the flat and normalized designs differ. Runs the same fixed question on both staging.flat_sales and the 3NF tables for the signed-in user's company, and reports the anomalies.",
                        inputSchema: compareDesignsInputSchema,
                        outputSchema: compareDesignsOutputSchema,
                        annotations: {
                                readOnlyHint: true,
                                destructiveHint: false,
                                idempotentHint: true,
                                openWorldHint: false,
                        },
                },
                async ({ question }) => {
                        if (!databaseUrl) {
                                return errorResult("The sales database is not configured. Set DATABASE_URL as a Worker secret and in .dev.vars for local runs.");
                        }
                        const pair = comparisonQueries[question as ComparisonName];
                        try {
                                const [flat, normalized, cityRows, categoryRows, priceRows, packedRows] =
                                        await Promise.all([
                                                queryAsOrg<Record<string, unknown>>(databaseUrl, orgId, pair.flat),
                                                queryAsOrg<Record<string, unknown>>(databaseUrl, orgId, pair.normalized),
                                                queryAsOrg<{ email: string; city_count: number; cities: string }>(databaseUrl, orgId, anomalyQueries.cityConflicts),
                                                queryAsOrg<{ product: string; category_count: number; categories: string }>(databaseUrl, orgId, anomalyQueries.categoryConflicts),
                                                queryAsOrg<{ product: string; price_count: number; min_price: number; max_price: number }>(databaseUrl, orgId, anomalyQueries.priceConflicts),
                                                queryAsOrg<{ rows_with_multiple_products: number }>(databaseUrl, orgId, anomalyQueries.packedCells),
                                        ]);

                                const flatRevenue = summarizeRevenue(flat);
                                const normalizedRevenue = summarizeRevenue(normalized);
                                const revenueDifference = flatRevenue !== null && normalizedRevenue !== null
                                        ? Math.round((flatRevenue - normalizedRevenue) * 100) / 100
                                        : null;

                                const anomalies: { kind: string; detail: string }[] = [];
                                for (const row of cityRows) {
                                        anomalies.push({
                                                kind: "update_anomaly_customer_city",
                                                detail: `${row.email} has ${row.city_count} different cities in staging.flat_sales (${row.cities}); the normalized customers table keeps one canonical city.`,
                                        });
                                }
                                for (const row of categoryRows) {
                                        anomalies.push({
                                                kind: "update_anomaly_category",
                                                detail: `${row.product} has ${row.category_count} different categories in staging.flat_sales (${row.categories}); the normalized categories table keeps one.`,
                                        });
                                }
                                for (const row of priceRows) {
                                        anomalies.push({
                                                kind: "price_history_in_flat_sheet",
                                                detail: `${row.product} appears with ${row.price_count} different prices (${row.min_price} to ${row.max_price}) in staging.flat_sales; normalized order_items.unit_price keeps the price at the time of sale while products.list_price holds the current catalog price.`,
                                        });
                                }
                                if (packedRows[0]?.rows_with_multiple_products) {
                                        anomalies.push({
                                                kind: "first_normal_form_violation",
                                                detail: `${packedRows[0].rows_with_multiple_products} flat row(s) pack several products into one line_items cell; 1NF expands them into one row per product line.`,
                                        });
                                }

                                const explanation = `The flat spreadsheet repeats customer, category and price facts on every line (${anomalies.length} anomaly finding(s)), so a report can split one customer across cities or show conflicting categories. The 3NF tables store each fact once, with org_id in every key, and keep unit_price on each order line as a deliberate copy of the price at the time of sale.`;

                                return {
                                        content: [{
                                                type: "text" as const,
                                                text: `Compared "${question}" on flat vs normalized data. Revenue difference (flat minus normalized): ${revenueDifference ?? "n/a"}. Found ${anomalies.length} anomaly finding(s). ${explanation}`,
                                        }],
                                        structuredContent: {
                                                question,
                                                flat,
                                                normalized,
                                                revenueDifference,
                                                anomalies,
                                                explanation,
                                        },
                                };
                        } catch (error) {
                                console.error("compare_designs failed:", question, error instanceof Error ? error.message : "unknown error");
                                return errorResult("Could not compare the flat and normalized designs. Please try again.");
                        }
                },
        );

        return server;
}

// One handler per Worker isolate: its in-process event bus is shared by
// subscriptions/listen streams. The factory still creates a fresh McpServer
// for every request; bindings in env are stable for this deployment and no
// request data is kept in memory.
let mcpHandler: StatelessMcpHandler | undefined;

export default {
        async fetch(request: Request, env: Env, ctx: ExecutionContext) {
                const url = new URL(request.url);

                if (url.pathname === "/__local-migrate") {
                        const localEnv = env as Env & {
                                BETTER_AUTH_SECRET: string;
                                MIGRATION_SECRET?: string;
                        };

                        if (
                                !["localhost", "127.0.0.1"].includes(url.hostname) ||
                                request.method !== "POST" ||
                                !localEnv.MIGRATION_SECRET ||
                                request.headers.get("x-migration-secret") !== localEnv.MIGRATION_SECRET
                        ) {
                                return new Response("Forbidden", { status: 403 });
                        }

                        const auth = createAuth(localEnv);
                        const migrations = await getMigrations(auth.options);
                        await migrations.runMigrations();

                        return Response.json({
                                success: true,
                                createdTables: migrations.toBeCreated.map((table) => table.table),
                        });
                }

                const authPage = handleAuthPage(request);
                if (authPage) {
                        return authPage;
                }

                if (
                        url.pathname.startsWith("/api/auth/") ||
                        url.pathname.startsWith("/oauth2/") ||
                        url.pathname.startsWith("/.well-known/")
                ) {
                        const auth = createAuth(
                                env as Env & { BETTER_AUTH_SECRET: string },
                        );
                        return auth.handler(request);
                }

                const auth = createAuth(
                        env as Env & { BETTER_AUTH_SECRET: string },
                );

                const protectedMcp = requireMcpAuth(
                        auth,
                        (authenticatedRequest, claims) => {
                                const userId = claims.sub;
                                const organizationId = claims.organization_id;
                                const clientId = claims.azp;
                                const token = authenticatedRequest.headers
                                        .get("authorization")
                                        ?.replace(/^Bearer\s+/i, "");

                                if (
                                        typeof userId !== "string" || !userId ||
                                        typeof organizationId !== "string" || !organizationId ||
                                        typeof clientId !== "string" || !clientId ||
                                        !token
                                ) {
                                        return new Response("Invalid access token identity.", {
                                                status: 401,
                                        });
                                }

                                if (!mcpHandler) {
                                        const created = createMcpHandler(
                                                async (requestContext) => {
                                                        const extra = requestContext.authInfo?.extra;
                                                        const userId = extra?.userId;
                                                        const organizationId = extra?.organizationId;

                                                        if (
                                                                typeof userId !== "string" ||
                                                                typeof organizationId !== "string"
                                                        ) {
                                                                throw new Error("Missing authenticated user or organization context.");
                                                        }

                                                        const authContext = await auth.$context;

                                                        return createServer(
                                                                env,
                                                                { userId, organizationId },
                                                                authContext.adapter,
                                                        );
                                                },
                                                { route: "/mcp" },
                                        );
                                        mcpHandler = created;
                                }

                                return mcpHandler.fetch(authenticatedRequest, {
                                        authInfo: {
                                                token,
                                                clientId,
                                                scopes: typeof claims.scope === "string"
                                                        ? claims.scope.split(" ").filter(Boolean)
                                                        : [],
                                                extra: { userId, organizationId },
                                        },
                                });
                        },
                        {
                                resource: "https://learn-mcp-step-05.umerfakih.workers.dev/mcp",
                        },
                );

                return protectedMcp(request);
        },
};
