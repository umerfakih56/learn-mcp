import { env, SELF, reset } from "cloudflare:test";
import { createAuth } from "../src/auth";
import { queryAsOrg } from "../src/db";
import { afterAll, beforeAll, expect, it } from "vitest";

const resource = "https://learn-mcp-step-05.umerfakih.workers.dev/mcp";
const redirectUri = "http://127.0.0.1/callback";

type CookieJar = Map<string, string>;

function makeJar() {
    const cookies: CookieJar = new Map();
    const save = (response: Response) => {
        const headers = response.headers as Headers & { getSetCookie?: () => string[] };
        const setCookies = headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""];
        for (const header of setCookies) {
            const pair = header.split(";", 1)[0];
            const i = pair.indexOf("=");
            if (i > 0) cookies.set(pair.slice(0, i), pair.slice(i + 1));
        }
    };
    const header = () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    return { save, header };
}

async function signup(name: string) {
    const jar = makeJar();
    const response = await SELF.fetch("http://localhost/api/auth/sign-up/email", {
        method: "POST",
        headers: { host: "localhost", "content-type": "application/json" },
        body: JSON.stringify({
            name,
            email: `${name.toLowerCase().replace(/[^a-z0-9]/g, "")}-${crypto.randomUUID()}@example.com`,
            password: "TestPassword123!",
        }),
    });
    expect(response.status, await response.clone().text()).toBe(200);
    jar.save(response);
    const data = await response.json() as { user: { id: string } };
    return { userId: data.user.id, jar };
}

async function fetchAccessToken(jar: ReturnType<typeof makeJar>) {
    const register = await SELF.fetch("http://localhost/api/auth/oauth2/register", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/json",
            origin: "http://localhost",
            cookie: jar.header(),
        },
        body: JSON.stringify({
            client_name: "Step 05 Vitest Client",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
            application_type: "native",
            resources: [resource],
        }),
    });
    expect(register.ok, await register.clone().text()).toBe(true);
    jar.save(register);
    const client = await register.json() as { client_id: string };

    const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");

    const authorizeUrl = new URL("http://localhost/api/auth/oauth2/authorize");
    authorizeUrl.search = new URLSearchParams({
        response_type: "code",
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource,
        state: crypto.randomUUID(),
    }).toString();

    const authorization = await SELF.fetch(authorizeUrl, {
        headers: { host: "localhost", cookie: jar.header() },
        redirect: "manual",
    });
    jar.save(authorization);
    expect([302, 303]).toContain(authorization.status);
    const oauthQuery = new URL(
        authorization.headers.get("location")!,
        "http://localhost",
    ).searchParams.toString();

    const consent = await SELF.fetch("http://localhost/api/auth/oauth2/consent", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/json",
            accept: "application/json",
            origin: "http://localhost",
            cookie: jar.header(),
        },
        body: JSON.stringify({ accept: true, oauth_query: oauthQuery }),
        redirect: "manual",
    });
    expect(consent.status, await consent.clone().text()).toBe(200);
    const consentData = await consent.json() as { url: string };
    const code = new URL(consentData.url).searchParams.get("code")!;
    expect(code).toBeTruthy();

    const tokenResponse = await SELF.fetch("http://localhost/api/auth/oauth2/token", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/x-www-form-urlencoded",
            origin: "http://localhost",
        },
        body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: client.client_id,
            code,
            redirect_uri: redirectUri,
            code_verifier: verifier,
            resource,
        }).toString(),
    });
    expect(tokenResponse.status, await tokenResponse.clone().text()).toBe(200);
    const tokenData = await tokenResponse.json() as { access_token: string };
    const payload = JSON.parse(
        atob(tokenData.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
    ) as { organization_id: string };
    return { token: tokenData.access_token, orgId: payload.organization_id };
}

// Copies the demo company's rows into a test organization using the same
// deterministic keys as db/seed.mjs, so the tools see realistic data.
const SEED_SQL = [
    `INSERT INTO staging.flat_sales
        (org_id, order_id, order_date, customer_name, customer_email, customer_city,
         product_name, category_name, unit_price, quantity, line_items)
     SELECT $1, order_id, order_date, customer_name, customer_email, customer_city,
            product_name, category_name, unit_price, quantity, line_items
     FROM staging.flat_sales WHERE org_id = 'demo-stockroom'`,
    `INSERT INTO staging.flat_sales_1nf
        (org_id, order_id, line_no, order_date, customer_name, customer_email,
         customer_city, product_name, category_name, unit_price, quantity)
     SELECT $1, order_id, line_no, order_date, customer_name, customer_email,
            customer_city, product_name, category_name, unit_price, quantity
     FROM staging.flat_sales_1nf WHERE org_id = 'demo-stockroom'`,
    `INSERT INTO staging.orders_2nf
        (org_id, order_id, order_date, customer_name, customer_email, customer_city)
     SELECT $1, order_id, order_date, customer_name, customer_email, customer_city
     FROM staging.orders_2nf WHERE org_id = 'demo-stockroom'`,
    `INSERT INTO staging.order_items_2nf
        (org_id, order_id, line_no, product_name, category_name, unit_price, quantity)
     SELECT $1, order_id, line_no, product_name, category_name, unit_price, quantity
     FROM staging.order_items_2nf WHERE org_id = 'demo-stockroom'`,
    `INSERT INTO public.customers (org_id, customer_id, full_name, email, city)
     SELECT $1, customer_id, full_name, email, city
     FROM public.customers WHERE org_id = 'demo-stockroom'`,
    `INSERT INTO public.categories (org_id, category_id, name)
     SELECT $1, category_id, name
     FROM public.categories WHERE org_id = 'demo-stockroom'`,
    `INSERT INTO public.products (org_id, product_id, name, category_id, list_price)
     SELECT $1, product_id, name, category_id, list_price
     FROM public.products WHERE org_id = 'demo-stockroom'`,
    `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
     SELECT $1, order_id, customer_id, order_date
     FROM public.orders WHERE org_id = 'demo-stockroom'`,
    `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
     SELECT $1, order_id, line_no, product_id, quantity, unit_price
     FROM public.order_items WHERE org_id = 'demo-stockroom'`,
];

async function seedForOrg(orgId: string) {
    const url = (env as Env & { DATABASE_URL: string }).DATABASE_URL;
    for (const sql of SEED_SQL) {
        await queryAsOrg(url, orgId, sql);
    }
}

type ToolResult = {
    content?: { type: string; text?: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
};

function parseResponses(body: string): { id?: string | number; result?: unknown; error?: unknown }[] {
    const trimmed = body.trim();
    if (trimmed.startsWith("{")) return [JSON.parse(trimmed)];
    return trimmed.split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice("data: ".length).trim()));
}

async function callTool(name: string, args: Record<string, unknown>, token: string): Promise<ToolResult> {
    const response = await SELF.fetch("http://localhost/mcp", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
        }),
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const message = parseResponses(await response.text()).find((candidate) => candidate.id === 1);
    expect(message?.error, JSON.stringify(message)).toBeUndefined();
    return message!.result as ToolResult;
}

let ownerToken = "";
let ownerOrgId = "";
let otherToken = "";
let otherOrgId = "";
let memberToken = "";

beforeAll(async () => {
    const migration = await SELF.fetch("http://localhost/__local-migrate", {
        method: "POST",
        headers: {
            host: "localhost",
            "x-migration-secret": "local-vitest-only-migration-secret-2026",
        },
    });
    expect(migration.status, await migration.clone().text()).toBe(200);

    const owner = await signup("Owner");
    const ownerAccess = await fetchAccessToken(owner.jar);
    ownerToken = ownerAccess.token;
    ownerOrgId = ownerAccess.orgId;
    await seedForOrg(ownerOrgId);

    // A second, independent company for the cross-tenant test.
    const other = await signup("Other");
    const otherAccess = await fetchAccessToken(other.jar);
    otherToken = otherAccess.token;
    otherOrgId = otherAccess.orgId;
    await seedForOrg(otherOrgId);

    const url = (env as Env & { DATABASE_URL: string }).DATABASE_URL;
    await queryAsOrg(url, otherOrgId, `INSERT INTO public.customers (org_id, customer_id, full_name, email, city)
        VALUES ($1, 'cust-secret-competitor', 'Secret Competitor', 'secret@other.example', 'Peshawar')`);
    await queryAsOrg(url, otherOrgId, `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
        VALUES ($1, '9999', 'cust-secret-competitor', '2026-12-20')`);
    await queryAsOrg(url, otherOrgId, `INSERT INTO public.products (org_id, product_id, name, category_id, list_price)
        VALUES ($1, 'prod-foreign-only', 'Foreign Only',
                (SELECT category_id FROM public.categories WHERE org_id = $1 LIMIT 1), 10.00)`);
    await queryAsOrg(url, otherOrgId, `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
        VALUES ($1, '9999', 1, 'prod-foreign-only', 1, 99999.00)`);

    // A regular member in the owner's company, to keep step 4's role check tested.
    const member = await signup("Member");
    const auth = createAuth(env as Env & { BETTER_AUTH_SECRET: string });
    await auth.api.addMember({
        body: { userId: member.userId, organizationId: ownerOrgId, role: "member" },
        headers: new Headers({ host: "localhost" }),
    });
    const activate = await SELF.fetch("http://localhost/api/auth/organization/set-active", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/json",
            origin: "http://localhost",
            cookie: member.jar.header(),
        },
        body: JSON.stringify({ organizationId: ownerOrgId }),
    });
    expect(activate.status, await activate.clone().text()).toBe(200);
    memberToken = (await fetchAccessToken(member.jar)).token;
}, 60000);

afterAll(async () => {
    await reset();
});

it("requires a verified access token for /mcp", async () => {
    const response = await SELF.fetch("http://localhost/mcp", {
        method: "POST",
        headers: { host: "localhost", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(response.status).toBe(401);
});

it("describes the flat, 1NF, 2NF and 3NF tables with company-scoped keys", async () => {
    const result = await callTool("describe_schema", {}, ownerToken);
    expect(result.isError).not.toBe(true);
    const tables = result.structuredContent?.tables as {
        schema: string; name: string; columns: { name: string; primaryKey: boolean }[];
        primaryKey: string[]; foreignKeys: { column: string; references: string }[];
    }[];
    expect(tables.map((t) => `${t.schema}.${t.name}`).sort()).toEqual([
        "public.categories", "public.customers", "public.order_items", "public.orders", "public.products",
        "staging.flat_sales", "staging.flat_sales_1nf", "staging.order_items_2nf", "staging.orders_2nf",
    ]);
    for (const table of tables) {
        expect(table.columns.some((c) => c.name === "org_id" && c.primaryKey), table.name).toBe(true);
        for (const fk of table.foreignKeys) {
            expect(fk.references.startsWith("public.") || fk.references.startsWith("staging.")).toBe(true);
            if (fk.column === "org_id") {
                expect(fk.references.endsWith(".org_id")).toBe(true);
            }
        }
        // Every composite foreign key carries org_id, so no row can point
        // across companies.
        if (table.foreignKeys.length > 0) {
            expect(table.foreignKeys.some((fk) => fk.column === "org_id")).toBe(true);
        }
        // No sample rows: only column metadata is returned.
        for (const column of table.columns) {
            expect(Object.keys(column).sort()).toEqual([
                "name", "nullable", "primaryKey", "references", "type",
            ]);
        }
    }
    const orderItems = tables.find((t) => t.name === "order_items")!;
    expect(orderItems.primaryKey).toEqual(["line_no", "order_id", "org_id"]);
});

it("answers all ten named questions with fixed SQL and consistent totals", async () => {
    const questions = [
        "monthly_revenue", "top_products", "best_customers", "revenue_by_category",
        "orders_per_month", "average_order_value", "top_cities", "product_catalog",
        "customer_directory", "largest_orders",
    ];
    let totalRevenue = 0;
    for (const question of questions) {
        const result = await callTool("answer_business_question", { question }, ownerToken);
        expect(result.isError, question).not.toBe(true);
        expect(result.structuredContent?.question).toBe(question);
        expect((result.structuredContent?.rows as unknown[]).length, question).toBeGreaterThan(0);
    }

    // Verify monthly_revenue against independent, differently-shaped queries.
    const monthly = await callTool("answer_business_question", { question: "monthly_revenue" }, ownerToken);
    const rows = monthly.structuredContent!.rows as { month: string; orders: number; revenue: number }[];
    expect(rows).toHaveLength(12);
    totalRevenue = Math.round(rows.reduce((sum, r) => sum + r.revenue, 0) * 100) / 100;

    const url = (env as Env & { DATABASE_URL: string }).DATABASE_URL;
    const [fromNormalized] = await queryAsOrg<{ total: number }>(
        url, ownerOrgId,
        "SELECT ROUND(SUM(quantity * unit_price), 2)::double precision AS total FROM public.order_items WHERE org_id = $1",
    );
    const [fromFlat1nf] = await queryAsOrg<{ total: number }>(
        url, ownerOrgId,
        "SELECT ROUND(SUM(quantity * unit_price), 2)::double precision AS total FROM staging.flat_sales_1nf WHERE org_id = $1",
    );
    expect(totalRevenue).toBe(fromNormalized.total);
    expect(totalRevenue).toBe(fromFlat1nf.total);

    const average = await callTool("answer_business_question", { question: "average_order_value" }, ownerToken);
    expect(average.structuredContent!.rows).toEqual([
        { average_order_value: Math.round((totalRevenue / 26) * 100) / 100, orders: 26 },
    ]);

    const catalog = await callTool("answer_business_question", { question: "product_catalog" }, ownerToken);
    const keyboard = (catalog.structuredContent!.rows as { product: string; category: string }[])
        .find((row) => row.product === "Mechanical Keyboard");
    expect(keyboard?.category).toBe("Accessories");
});

it("rejects any question outside the fixed enum", async () => {
    const response = await SELF.fetch("http://localhost/mcp", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({
            jsonrpc: "2.0",
            id: 7,
            method: "tools/call",
            params: { name: "answer_business_question", arguments: { question: "SELECT * FROM customers" } },
        }),
    });
    const body = await response.text();
    const message = parseResponses(body).find((candidate) => candidate.id === 7);
    expect((message?.result as ToolResult).isError).toBe(true);
    expect((message?.result as ToolResult).content?.[0].text).toContain("Input validation error");
});

it("compares flat and normalized designs and reports the planted anomalies", async () => {
    for (const question of ["top_products", "best_customers", "monthly_revenue"]) {
        const result = await callTool("compare_designs", { question }, ownerToken);
        expect(result.isError, question).not.toBe(true);
        expect((result.structuredContent!.flat as unknown[]).length).toBeGreaterThan(0);
        expect((result.structuredContent!.normalized as unknown[]).length).toBeGreaterThan(0);
        const anomalies = result.structuredContent!.anomalies as { kind: string; detail: string }[];
        expect(anomalies.map((a) => a.kind).sort()).toEqual([
            "first_normal_form_violation",
            "price_history_in_flat_sheet",
            "update_anomaly_category",
            "update_anomaly_customer_city",
        ]);
        expect(anomalies.find((a) => a.kind === "update_anomaly_customer_city")?.detail)
            .toContain("Islamabad, Lahore");
        expect(anomalies.find((a) => a.kind === "first_normal_form_violation")?.detail)
            .toContain("4 flat row(s)");
    }

    // The flat sheet's main product column misses products packed into
    // line_items cells, so its top_products revenue is lower than 3NF's.
    const top = await callTool("compare_designs", { question: "top_products" }, ownerToken);
    expect(top.structuredContent!.revenueDifference as number).toBeLessThan(0);
});

it("keeps one company's rows out of every tool result", async () => {
    const url = (env as Env & { DATABASE_URL: string }).DATABASE_URL;
    const planted = await queryAsOrg<{ count: number }>(
        url, otherOrgId,
        "SELECT count(*)::int AS count FROM public.customers WHERE org_id = $1 AND full_name = 'Secret Competitor'",
    );
    expect(planted[0].count).toBe(1);

    const questions = [
        "monthly_revenue", "top_products", "best_customers", "revenue_by_category",
        "orders_per_month", "average_order_value", "top_cities", "product_catalog",
        "customer_directory", "largest_orders",
    ];
    for (const question of questions) {
        const result = await callTool("answer_business_question", { question }, ownerToken);
        expect(JSON.stringify(result.structuredContent), question).not.toContain("Secret Competitor");
    }
    for (const question of ["top_products", "best_customers", "monthly_revenue"]) {
        const result = await callTool("compare_designs", { question }, ownerToken);
        expect(JSON.stringify(result.structuredContent), question).not.toContain("Secret Competitor");
    }
    const schema = await callTool("describe_schema", {}, ownerToken);
    expect(schema.isError).not.toBe(true);

    // The other company can see its own planted customer.
    const otherDirectory = await callTool("answer_business_question", { question: "customer_directory" }, otherToken);
    expect(JSON.stringify(otherDirectory.structuredContent)).toContain("Secret Competitor");
});

it("enforces schema constraints that protect normalized data", async () => {
    const url = (env as Env & { DATABASE_URL: string }).DATABASE_URL;
    await expect(
        queryAsOrg(url, ownerOrgId,
            `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
             VALUES ($1, '1001', -1, (SELECT product_id FROM public.products WHERE org_id = $1 LIMIT 1), -3, 10.00)`,
        ),
    ).rejects.toThrow(/quantity|CHECK/i);

    await expect(
        queryAsOrg(url, ownerOrgId,
            `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
             VALUES ($1, '1001', -2, (SELECT product_id FROM public.products WHERE org_id = $1 LIMIT 1), 1, 10.00)`,
        ),
    ).rejects.toThrow(/line_no|CHECK/i);

    // The composite foreign key includes org_id: ownerOrgId cannot reference
    // a product that exists only under otherOrgId.
    await expect(
        queryAsOrg(url, ownerOrgId,
            `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
             VALUES ($1, '1001', 999, 'prod-foreign-only', 1, 10.00)`,
        ),
    ).rejects.toThrow(/foreign key/i);
});

it("keeps step 4's role check on list_company_members", async () => {
    const ownerResult = await callTool("list_company_members", {}, ownerToken);
    expect(ownerResult.isError).not.toBe(true);
    expect(ownerResult.structuredContent?.count).toBe(2);

    const memberResult = await callTool("list_company_members", {}, memberToken);
    expect(memberResult.isError).toBe(true);
    expect(memberResult.content?.[0].text).toContain("Forbidden");
});
