-- +migrate Up
-- Third normal form (3NF): no non-key column depends on another non-key
-- column, so each fact lives once, in the table it describes.
-- Company is part of every primary and foreign key: a row for one company
-- can never point at a customer, product or order belonging to another.
--
-- One deliberate break from 3NF: order_items.unit_price. It is a copy kept
-- on purpose, because the price at the time of sale must not change when
-- products.list_price changes later (order 1002 sold the USB-C Hub at 45.00).

CREATE TABLE public.customers (
    org_id          TEXT NOT NULL,
    customer_id     TEXT NOT NULL,
    full_name       TEXT NOT NULL CHECK (length(trim(full_name)) > 0),
    email           TEXT NOT NULL CHECK (email LIKE '%@%'),
    city            TEXT NOT NULL CHECK (length(trim(city)) > 0),
    PRIMARY KEY (org_id, customer_id),
    UNIQUE (org_id, email)
);

CREATE TABLE public.categories (
    org_id          TEXT NOT NULL,
    category_id     TEXT NOT NULL,
    name            TEXT NOT NULL CHECK (length(trim(name)) > 0),
    PRIMARY KEY (org_id, category_id),
    UNIQUE (org_id, name)
);

CREATE TABLE public.products (
    org_id          TEXT NOT NULL,
    product_id      TEXT NOT NULL,
    name            TEXT NOT NULL CHECK (length(trim(name)) > 0),
    category_id     TEXT NOT NULL,
    list_price      NUMERIC(12, 2) NOT NULL CHECK (list_price >= 0),
    PRIMARY KEY (org_id, product_id),
    UNIQUE (org_id, name),
    FOREIGN KEY (org_id, category_id)
        REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE public.orders (
    org_id          TEXT NOT NULL,
    order_id        TEXT NOT NULL,
    customer_id     TEXT NOT NULL,
    order_date      DATE NOT NULL,
    PRIMARY KEY (org_id, order_id),
    FOREIGN KEY (org_id, customer_id)
        REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE public.order_items (
    org_id          TEXT NOT NULL,
    order_id        TEXT NOT NULL,
    line_no         INTEGER NOT NULL CHECK (line_no > 0),
    product_id      TEXT NOT NULL,
    quantity        INTEGER NOT NULL CHECK (quantity > 0),
    unit_price      NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
    PRIMARY KEY (org_id, order_id, line_no),
    UNIQUE (org_id, order_id, product_id),
    FOREIGN KEY (org_id, order_id)
        REFERENCES public.orders (org_id, order_id),
    FOREIGN KEY (org_id, product_id)
        REFERENCES public.products (org_id, product_id)
);

CREATE INDEX orders_org_date_idx ON public.orders (org_id, order_date);
CREATE INDEX order_items_org_product_idx ON public.order_items (org_id, product_id);
CREATE INDEX products_org_category_idx ON public.products (org_id, category_id);

-- Customer details: one row per email. The earliest order's city is the
-- canonical one; the conflicting Lahore/Islamabad values stay in staging for
-- compare_designs to reveal.
INSERT INTO public.customers (org_id, customer_id, full_name, email, city)
SELECT DISTINCT ON (org_id, lower(customer_email))
       org_id, 'cust-' || md5(lower(customer_email)),
       customer_name, lower(customer_email), customer_city
FROM staging.orders_2nf
ORDER BY org_id, lower(customer_email), order_date;

-- Canonical category names: the flat sheet called Mechanical Keyboard both
-- "Peripherals" and "Accessories"; the normalized design keeps one name.
INSERT INTO public.categories (org_id, category_id, name)
SELECT DISTINCT org_id,
       'cat-' || md5(lower(
           CASE WHEN lower(category_name) = 'peripherals'
                THEN 'Accessories' ELSE category_name END
       )),
       CASE WHEN lower(category_name) = 'peripherals'
            THEN 'Accessories' ELSE category_name END
FROM staging.order_items_2nf;

-- Products: the latest line's price becomes list_price, while each order line
-- keeps the price it actually sold at in order_items.unit_price.
INSERT INTO public.products (org_id, product_id, name, category_id, list_price)
SELECT DISTINCT ON (org_id, lower(product_name))
       org_id,
       'prod-' || md5(lower(product_name)),
       product_name,
       'cat-' || md5(lower(
           CASE WHEN lower(category_name) = 'peripherals'
                THEN 'Accessories' ELSE category_name END
       )),
       unit_price
FROM staging.order_items_2nf
ORDER BY org_id, lower(product_name), line_no DESC;

INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
SELECT o.org_id, o.order_id,
       'cust-' || md5(lower(o.customer_email)), o.order_date
FROM staging.orders_2nf o;

INSERT INTO public.order_items
    (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT i.org_id, i.order_id, i.line_no,
       'prod-' || md5(lower(i.product_name)), i.quantity, i.unit_price
FROM staging.order_items_2nf i;

-- +migrate Down
DROP TABLE IF EXISTS public.order_items;
DROP TABLE IF EXISTS public.orders;
DROP TABLE IF EXISTS public.products;
DROP TABLE IF EXISTS public.categories;
DROP TABLE IF EXISTS public.customers;
