-- +migrate Up
-- Second normal form (2NF): every non-key column depends on the WHOLE key.
-- In staging.flat_sales_1nf the key is (org_id, order_id, line_no), but
-- order_date and the customer's details depend only on (org_id, order_id).
-- Moving those facts into orders_2nf removes the partial-key dependency.
-- Product facts still repeat on every line; 3NF handles those next.

CREATE TABLE staging.orders_2nf (
    org_id          TEXT NOT NULL,
    order_id        TEXT NOT NULL,
    order_date      DATE NOT NULL,
    customer_name   TEXT NOT NULL,
    customer_email  TEXT NOT NULL,
    customer_city   TEXT NOT NULL,
    PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.order_items_2nf (
    org_id          TEXT NOT NULL,
    order_id        TEXT NOT NULL,
    line_no         INTEGER NOT NULL CHECK (line_no > 0),
    product_name    TEXT NOT NULL,
    category_name   TEXT NOT NULL,
    unit_price      NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
    quantity        INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (org_id, order_id, line_no),
    FOREIGN KEY (org_id, order_id)
        REFERENCES staging.orders_2nf (org_id, order_id)
);

-- One row per order: DISTINCT ON keeps the first line's header values.
INSERT INTO staging.orders_2nf
    (org_id, order_id, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT ON (org_id, order_id)
       org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM staging.flat_sales_1nf
ORDER BY org_id, order_id, line_no;

INSERT INTO staging.order_items_2nf
    (org_id, order_id, line_no, product_name, category_name, unit_price, quantity)
SELECT org_id, order_id, line_no, product_name, category_name, unit_price, quantity
FROM staging.flat_sales_1nf;

-- +migrate Down
DROP TABLE IF EXISTS staging.order_items_2nf;
DROP TABLE IF EXISTS staging.orders_2nf;
