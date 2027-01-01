// Copies the demo company's sales rows into your own signed-in company so
// your account sees the same data. Usage:
//   npm run db:seed -- <your-organization-id>
// Find your organization ID by signing in to your step 05 server and reading
// the `organization_id` claim from your OAuth access token, or from D1.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeClient } from "./migrate.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const DEMO_ORG_ID = "demo-stockroom";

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

const COPIES = [
    `INSERT INTO staging.flat_sales
        (org_id, order_id, order_date, customer_name, customer_email, customer_city,
         product_name, category_name, unit_price, quantity, line_items)
     SELECT $1, order_id, order_date, customer_name, customer_email, customer_city,
            product_name, category_name, unit_price, quantity, line_items
     FROM staging.flat_sales WHERE org_id = $2`,
    `INSERT INTO staging.flat_sales_1nf
        (org_id, order_id, line_no, order_date, customer_name, customer_email,
         customer_city, product_name, category_name, unit_price, quantity)
     SELECT $1, order_id, line_no, order_date, customer_name, customer_email,
            customer_city, product_name, category_name, unit_price, quantity
     FROM staging.flat_sales_1nf WHERE org_id = $2`,
    `INSERT INTO staging.orders_2nf
        (org_id, order_id, order_date, customer_name, customer_email, customer_city)
     SELECT $1, order_id, order_date, customer_name, customer_email, customer_city
     FROM staging.orders_2nf WHERE org_id = $2`,
    `INSERT INTO staging.order_items_2nf
        (org_id, order_id, line_no, product_name, category_name, unit_price, quantity)
     SELECT $1, order_id, line_no, product_name, category_name, unit_price, quantity
     FROM staging.order_items_2nf WHERE org_id = $2`,
    `INSERT INTO public.customers (org_id, customer_id, full_name, email, city)
     SELECT $1, customer_id, full_name, email, city
     FROM public.customers WHERE org_id = $2`,
    `INSERT INTO public.categories (org_id, category_id, name)
     SELECT $1, category_id, name
     FROM public.categories WHERE org_id = $2`,
    `INSERT INTO public.products (org_id, product_id, name, category_id, list_price)
     SELECT $1, product_id, name, category_id, list_price
     FROM public.products WHERE org_id = $2`,
    `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
     SELECT $1, order_id, customer_id, order_date
     FROM public.orders WHERE org_id = $2`,
    `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
     SELECT $1, order_id, line_no, product_id, quantity, unit_price
     FROM public.order_items WHERE org_id = $2`,
];

async function main() {
    loadEnv();
    const targetOrgId = process.argv[2] ?? process.env.TARGET_ORG_ID;
    if (!targetOrgId || targetOrgId === DEMO_ORG_ID) {
        throw new Error("Pass your own organization ID: npm run db:seed -- <organization-id>");
    }

    const client = makeClient();
    await client.connect();
    try {
        await client.query("BEGIN");
        const existing = await client.query(
            "SELECT count(*)::int AS count FROM public.customers WHERE org_id = $1",
            [targetOrgId],
        );
        if (existing.rows[0].count > 0) {
            await client.query("ROLLBACK");
            console.log(`Company ${targetOrgId} already has ${existing.rows[0].count} customer(s); nothing copied.`);
            return;
        }
        for (const sql of COPIES) {
            await client.query(sql, [targetOrgId, DEMO_ORG_ID]);
        }
        await client.query("COMMIT");
        console.log(`Copied demo sales data into company ${targetOrgId}.`);
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        await client.end();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
