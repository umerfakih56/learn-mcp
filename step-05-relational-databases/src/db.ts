import { Client } from "pg";

/**
 * Every tool query is fixed, reviewed SQL that takes $1 = org_id from the
 * verified OAuth token. This helper opens one short-lived connection per call,
 * sets the company for the transaction, and closes it in finally. Step 6
 * replaces the connection string with a Hyperdrive binding and enforces row-level
 * security on this transaction setting.
 */
export async function queryAsOrg<T extends Record<string, unknown>>(
    connectionString: string,
    orgId: string,
    sql: string,
    params: readonly unknown[] = [],
): Promise<T[]> {
    const client = new Client({
        connectionString,
        ssl: connectionString.includes("sslmode=disable")
            ? false
            : { rejectUnauthorized: false },
    });
    // A dropped connection emits 'error'; without a listener it becomes an
    // unhandled exception that crashes the request.
    client.on("error", (error) => {
        // client.end() closes the socket; pg may emit this harmless error.
        if (error.message !== "This socket has been closed.") {
            console.error("Postgres client error:", error.message);
        }
    });

    await client.connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
        const result = await client.query(sql, [orgId, ...params]);
        await client.query("COMMIT");
        return result.rows as T[];
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        await client.end().catch(() => {});
    }
}

export const businessQuestionNames = [
    "monthly_revenue",
    "top_products",
    "best_customers",
    "revenue_by_category",
    "orders_per_month",
    "average_order_value",
    "top_cities",
    "product_catalog",
    "customer_directory",
    "largest_orders",
] as const;

export type BusinessQuestion = (typeof businessQuestionNames)[number];

export const businessQuestions: Record<
    BusinessQuestion,
    { description: string; sql: string }
> = {
    monthly_revenue: {
        description: "Total sales revenue and order count for each month.",
        sql: `SELECT to_char(o.order_date, 'YYYY-MM') AS month,
                     count(DISTINCT o.order_id)::int AS orders,
                     ROUND(SUM(oi.quantity * oi.unit_price), 2)::double precision AS revenue
              FROM public.orders o
              JOIN public.order_items oi
                ON oi.org_id = o.org_id AND oi.order_id = o.order_id
              WHERE o.org_id = $1
              GROUP BY 1 ORDER BY 1`,
    },
    top_products: {
        description: "Products ranked by units sold and revenue.",
        sql: `SELECT p.name AS product,
                     SUM(oi.quantity)::int AS units_sold,
                     ROUND(SUM(oi.quantity * oi.unit_price), 2)::double precision AS revenue
              FROM public.products p
              JOIN public.order_items oi
                ON oi.org_id = p.org_id AND oi.product_id = p.product_id
              WHERE p.org_id = $1
              GROUP BY p.name
              ORDER BY revenue DESC, p.name
              LIMIT 10`,
    },
    best_customers: {
        description: "Customers ranked by total revenue and order count.",
        sql: `SELECT c.full_name AS customer, c.city,
                     count(DISTINCT o.order_id)::int AS orders,
                     ROUND(SUM(oi.quantity * oi.unit_price), 2)::double precision AS revenue
              FROM public.customers c
              JOIN public.orders o
                ON o.org_id = c.org_id AND o.customer_id = c.customer_id
              JOIN public.order_items oi
                ON oi.org_id = o.org_id AND oi.order_id = o.order_id
              WHERE c.org_id = $1
              GROUP BY c.customer_id, c.full_name, c.city
              ORDER BY revenue DESC, c.full_name
              LIMIT 10`,
    },
    revenue_by_category: {
        description: "Revenue and units sold grouped by product category.",
        sql: `SELECT cat.name AS category,
                     SUM(oi.quantity)::int AS units_sold,
                     ROUND(SUM(oi.quantity * oi.unit_price), 2)::double precision AS revenue
              FROM public.categories cat
              JOIN public.products p
                ON p.org_id = cat.org_id AND p.category_id = cat.category_id
              JOIN public.order_items oi
                ON oi.org_id = p.org_id AND oi.product_id = p.product_id
              WHERE cat.org_id = $1
              GROUP BY cat.name
              ORDER BY revenue DESC, cat.name`,
    },
    orders_per_month: {
        description: "Number of orders placed in each month.",
        sql: `SELECT to_char(order_date, 'YYYY-MM') AS month,
                     count(*)::int AS orders
              FROM public.orders
              WHERE org_id = $1
              GROUP BY 1 ORDER BY 1`,
    },
    average_order_value: {
        description: "Average total value of an order, with the order count.",
        sql: `SELECT ROUND(AVG(order_total), 2)::double precision AS average_order_value,
                     count(*)::int AS orders
              FROM (
                  SELECT o.order_id, SUM(oi.quantity * oi.unit_price) AS order_total
                  FROM public.orders o
                  JOIN public.order_items oi
                    ON oi.org_id = o.org_id AND oi.order_id = o.order_id
                  WHERE o.org_id = $1
                  GROUP BY o.order_id
              ) t`,
    },
    top_cities: {
        description: "Cities ranked by revenue and order count.",
        sql: `SELECT c.city,
                     count(DISTINCT o.order_id)::int AS orders,
                     ROUND(SUM(oi.quantity * oi.unit_price), 2)::double precision AS revenue
              FROM public.customers c
              JOIN public.orders o
                ON o.org_id = c.org_id AND o.customer_id = c.customer_id
              JOIN public.order_items oi
                ON oi.org_id = o.org_id AND oi.order_id = o.order_id
              WHERE c.org_id = $1
              GROUP BY c.city
              ORDER BY revenue DESC, c.city
              LIMIT 10`,
    },
    product_catalog: {
        description: "Products with their canonical category and current list price.",
        sql: `SELECT p.name AS product, cat.name AS category,
                     p.list_price::double precision AS list_price
              FROM public.products p
              JOIN public.categories cat
                ON cat.org_id = p.org_id AND cat.category_id = p.category_id
              WHERE p.org_id = $1
              ORDER BY p.name`,
    },
    customer_directory: {
        description: "Customers with their one canonical city.",
        sql: `SELECT full_name AS customer, email, city
              FROM public.customers
              WHERE org_id = $1
              ORDER BY full_name
              LIMIT 25`,
    },
    largest_orders: {
        description: "Orders with the highest total value.",
        sql: `SELECT o.order_id,
                     to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
                     c.full_name AS customer,
                     ROUND(SUM(oi.quantity * oi.unit_price), 2)::double precision AS order_total
              FROM public.orders o
              JOIN public.customers c
                ON c.org_id = o.org_id AND c.customer_id = o.customer_id
              JOIN public.order_items oi
                ON oi.org_id = o.org_id AND oi.order_id = o.order_id
              WHERE o.org_id = $1
              GROUP BY o.order_id, o.order_date, c.full_name
              ORDER BY order_total DESC, o.order_id
              LIMIT 10`,
    },
};

export const describeSchemaSql = `SELECT c.table_schema AS "schema",
       c.table_name AS "table",
       c.column_name AS "column",
       c.data_type AS "type",
       c.is_nullable = 'YES' AS "nullable",
       EXISTS (
           SELECT 1 FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu
             ON kcu.constraint_catalog = tc.constraint_catalog
            AND kcu.constraint_schema = tc.constraint_schema
            AND kcu.constraint_name = tc.constraint_name
            AND kcu.table_name = tc.table_name
           WHERE tc.constraint_type = 'PRIMARY KEY'
             AND tc.table_schema = c.table_schema
             AND tc.table_name = c.table_name
             AND kcu.column_name = c.column_name
       ) AS "primaryKey",
       (
           -- pg_constraint conkey/confkey pair the columns positionally, so a
           -- composite (org_id, order_id) key maps order_id -> orders.order_id.
           SELECT refns.nspname || '.' || ref.relname || '.' || refatt.attname
           FROM pg_constraint fk
           JOIN pg_class tbl ON tbl.oid = fk.conrelid
           JOIN pg_namespace tblns ON tblns.oid = tbl.relnamespace
           JOIN pg_class ref ON ref.oid = fk.confrelid
           JOIN pg_namespace refns ON refns.oid = ref.relnamespace
           JOIN LATERAL unnest(fk.conkey, fk.confkey)
               WITH ORDINALITY AS pair(attnum, refattnum, ord) ON true
           JOIN pg_attribute refatt
             ON refatt.attrelid = fk.confrelid AND refatt.attnum = pair.refattnum
           WHERE fk.contype = 'f'
             AND tblns.nspname = c.table_schema
             AND tbl.relname = c.table_name
             AND pair.attnum = (
                 SELECT a.attnum FROM pg_attribute a
                 WHERE a.attrelid = fk.conrelid AND a.attname = c.column_name
             )
           LIMIT 1
       ) AS "references"
FROM information_schema.columns c
WHERE c.table_schema IN ('public', 'staging')
  AND c.table_name <> 'schema_migrations'
  AND $1::text IS NOT NULL  -- binds the company through the same helper as data queries
ORDER BY c.table_schema, c.table_name, c.ordinal_position`;

export const comparisonNames = [
    "top_products",
    "best_customers",
    "monthly_revenue",
] as const;

export type ComparisonName = (typeof comparisonNames)[number];

export const comparisonQueries: Record<
    ComparisonName,
    { flat: string; normalized: string }
> = {
    top_products: {
        flat: `SELECT product_name AS product,
                      SUM(quantity)::int AS units_sold,
                      ROUND(SUM(quantity * unit_price), 2)::double precision AS revenue
               FROM staging.flat_sales
               WHERE org_id = $1
               GROUP BY product_name
               ORDER BY revenue DESC, product_name
               LIMIT 10`,
        normalized: businessQuestions.top_products.sql,
    },
    best_customers: {
        // Grouping by city mirrors what a report over the flat sheet does when
        // a customer's city changed: one customer appears under two cities.
        flat: `SELECT customer_name AS customer, customer_city AS city,
                      ROUND(SUM(quantity * unit_price), 2)::double precision AS revenue
               FROM staging.flat_sales
               WHERE org_id = $1
               GROUP BY customer_name, customer_city
               ORDER BY revenue DESC, customer_name
               LIMIT 10`,
        normalized: businessQuestions.best_customers.sql,
    },
    monthly_revenue: {
        flat: `SELECT to_char(order_date, 'YYYY-MM') AS month,
                      ROUND(SUM(quantity * unit_price), 2)::double precision AS revenue
               FROM staging.flat_sales
               WHERE org_id = $1
               GROUP BY 1 ORDER BY 1`,
        normalized: businessQuestions.monthly_revenue.sql,
    },
};

export const anomalyQueries = {
    cityConflicts: `SELECT customer_email AS email,
                           count(DISTINCT customer_city)::int AS city_count,
                           string_agg(DISTINCT customer_city, ', ' ORDER BY customer_city) AS cities
                    FROM staging.flat_sales
                    WHERE org_id = $1
                    GROUP BY customer_email
                    HAVING count(DISTINCT customer_city) > 1`,
    categoryConflicts: `SELECT product_name AS product,
                               count(DISTINCT category_name)::int AS category_count,
                               string_agg(DISTINCT category_name, ', ' ORDER BY category_name) AS categories
                        FROM staging.flat_sales
                        WHERE org_id = $1
                        GROUP BY product_name
                        HAVING count(DISTINCT category_name) > 1`,
    priceConflicts: `SELECT product_name AS product,
                            count(DISTINCT unit_price)::int AS price_count,
                            min(unit_price)::double precision AS min_price,
                            max(unit_price)::double precision AS max_price
                     FROM staging.flat_sales
                     WHERE org_id = $1
                     GROUP BY product_name
                     HAVING count(DISTINCT unit_price) > 1`,
    packedCells: `SELECT count(*)::int AS rows_with_multiple_products
                  FROM staging.flat_sales
                  WHERE org_id = $1 AND line_items IS NOT NULL`,
};
