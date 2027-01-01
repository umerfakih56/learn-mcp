-- +migrate Up
-- First normal form (1NF): one value per cell, no repeating groups.
-- The only 1NF break in staging.flat_sales is line_items, where a few rows
-- pack several products into a single text cell. We expand those cells into
-- one row per product line. line_no = row_id * 10 + item position keeps every
-- line distinct even when an order has both a normal row and a packed cell.

CREATE TABLE staging.flat_sales_1nf (
    row_id          BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
    org_id          TEXT NOT NULL,
    order_id        TEXT NOT NULL,
    line_no         INTEGER NOT NULL CHECK (line_no > 0),
    order_date      DATE NOT NULL,
    customer_name   TEXT NOT NULL,
    customer_email  TEXT NOT NULL,
    customer_city   TEXT NOT NULL,
    product_name    TEXT NOT NULL,
    category_name   TEXT NOT NULL,
    unit_price      NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
    quantity        INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (org_id, order_id, line_no)
);

-- The main product column is always a real line item, even on rows that also
-- carry a packed line_items cell.
INSERT INTO staging.flat_sales_1nf
    (org_id, order_id, line_no, order_date, customer_name, customer_email,
     customer_city, product_name, category_name, unit_price, quantity)
SELECT f.org_id, f.order_id, (f.row_id * 10)::integer, f.order_date,
       f.customer_name, f.customer_email, f.customer_city,
       f.product_name, f.category_name, f.unit_price, f.quantity
FROM staging.flat_sales f;

-- Extra products packed into line_items as "Category: Product x qty @ price"
-- entries: unnest turns the list into rows, regexp_match pulls out the fields.
INSERT INTO staging.flat_sales_1nf
    (org_id, order_id, line_no, order_date, customer_name, customer_email,
     customer_city, product_name, category_name, unit_price, quantity)
SELECT f.org_id, f.order_id, (f.row_id * 10 + p.ord)::integer, f.order_date,
       f.customer_name, f.customer_email, f.customer_city,
       trim(m[2]), trim(m[1]),
       m[4]::numeric(12, 2), m[3]::integer
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(string_to_array(f.line_items, ';'))
    WITH ORDINALITY AS p(item, ord)
CROSS JOIN LATERAL regexp_match(
    trim(p.item),
    '^(.+?): (.+?) x ([0-9]+) @ ([0-9]+(?:\.[0-9]{2})?)$'
) AS m
WHERE f.line_items IS NOT NULL;

-- +migrate Down
DROP TABLE IF EXISTS staging.flat_sales_1nf;
