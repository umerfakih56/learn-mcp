-- +migrate Up
-- Step 1 of the normalization walkthrough: a flat sales spreadsheet.
-- Every order line repeats the customer's details and the product's name,
-- category and price. A few rows even pack several products into one cell
-- (line_items), which breaks first normal form.
--
-- Deliberate anomalies for compare_designs and the NOTES.md walkthrough:
--   * Update anomaly: Ayesha Khan's city is Lahore in Jan-Jun and Islamabad
--     from July onward; changing her city would require editing many rows.
--   * Update anomaly: "USB-C Hub" is 45.00 on order 1002 and 49.00 later,
--     and "Mechanical Keyboard" has two different category names.
--   * Insert anomaly: there is nowhere to store a new customer or product
--     until they place an order.
--   * Delete anomaly: deleting the only flat row mentioning "Laptop Stand"
--     loses its name, category and price completely.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
    row_id          BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
    org_id          TEXT NOT NULL,
    order_id        TEXT NOT NULL,
    order_date      DATE NOT NULL,
    customer_name   TEXT NOT NULL,
    customer_email  TEXT NOT NULL,
    customer_city   TEXT NOT NULL,
    product_name    TEXT NOT NULL,
    category_name   TEXT NOT NULL,
    unit_price      NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
    quantity        INTEGER NOT NULL CHECK (quantity > 0),
    line_items      TEXT,
    PRIMARY KEY (org_id, row_id)
);

INSERT INTO staging.flat_sales
    (org_id, order_id, order_date, customer_name, customer_email, customer_city,
     product_name, category_name, unit_price, quantity, line_items)
VALUES
    ('demo-stockroom', '1001', '2026-01-08', 'Ayesha Khan', 'ayesha@northstar-retail.example', 'Lahore', 'Wireless Mouse', 'Accessories', 24.50, 4, NULL),
    ('demo-stockroom', '1002', '2026-01-19', 'Bilal Ahmed', 'bilal@citymart.example', 'Karachi', 'USB-C Hub', 'Accessories', 45.00, 2, NULL),
    ('demo-stockroom', '1003', '2026-02-03', 'Fatima Ali', 'fatima@cornerstore.example', 'Lahore', '24-inch Monitor', 'Displays', 219.00, 2, NULL),
    ('demo-stockroom', '1004', '2026-02-14', 'Ayesha Khan', 'ayesha@northstar-retail.example', 'Lahore', 'Mechanical Keyboard', 'Peripherals', 89.00, 3, NULL),
    ('demo-stockroom', '1005', '2026-03-02', 'Usman Tariq', 'usman@metrodistributors.example', 'Rawalpindi', 'Standing Desk', 'Furniture', 349.00, 1, NULL),
    ('demo-stockroom', '1006', '2026-03-21', 'Zainab Malik', 'zainab@fairway-grocers.example', 'Multan', 'Desk Lamp', 'Furniture', 39.50, 5, NULL),
    ('demo-stockroom', '1007', '2026-04-06', 'Bilal Ahmed', 'bilal@citymart.example', 'Karachi', 'USB-C Hub', 'Accessories', 49.00, 4, NULL),
    ('demo-stockroom', '1008', '2026-04-18', 'Ayesha Khan', 'ayesha@northstar-retail.example', 'Lahore', 'Wireless Mouse', 'Accessories', 24.50, 6, 'Furniture: Desk Lamp x 2 @ 39.50; Accessories: Mechanical Keyboard x 1 @ 89.00'),
    ('demo-stockroom', '1009', '2026-05-09', 'Fatima Ali', 'fatima@cornerstore.example', 'Lahore', '24-inch Monitor', 'Displays', 219.00, 1, NULL),
    ('demo-stockroom', '1010', '2026-05-25', 'Usman Tariq', 'usman@metrodistributors.example', 'Rawalpindi', 'Standing Desk', 'Furniture', 349.00, 2, NULL),
    ('demo-stockroom', '1011', '2026-06-11', 'Zainab Malik', 'zainab@fairway-grocers.example', 'Multan', 'Wireless Mouse', 'Accessories', 24.50, 8, NULL),
    ('demo-stockroom', '1012', '2026-06-27', 'Bilal Ahmed', 'bilal@citymart.example', 'Karachi', 'Mechanical Keyboard', 'Accessories', 89.00, 2, NULL),
    ('demo-stockroom', '1013', '2026-07-04', 'Ayesha Khan', 'ayesha@northstar-retail.example', 'Islamabad', '24-inch Monitor', 'Displays', 219.00, 2, NULL),
    ('demo-stockroom', '1014', '2026-07-19', 'Fatima Ali', 'fatima@cornerstore.example', 'Lahore', 'Desk Lamp', 'Furniture', 39.50, 6, NULL),
    ('demo-stockroom', '1015', '2026-08-03', 'Usman Tariq', 'usman@metrodistributors.example', 'Rawalpindi', 'Wireless Mouse', 'Accessories', 24.50, 10, NULL),
    ('demo-stockroom', '1016', '2026-08-15', 'Zainab Malik', 'zainab@fairway-grocers.example', 'Multan', '24-inch Monitor', 'Displays', 219.00, 1, NULL),
    ('demo-stockroom', '1017', '2026-08-28', 'Ayesha Khan', 'ayesha@northstar-retail.example', 'Islamabad', 'Standing Desk', 'Furniture', 349.00, 1, 'Accessories: USB-C Hub x 3 @ 49.00; Furniture: Desk Lamp x 2 @ 39.50'),
    ('demo-stockroom', '1018', '2026-09-09', 'Bilal Ahmed', 'bilal@citymart.example', 'Karachi', '24-inch Monitor', 'Displays', 219.00, 3, NULL),
    ('demo-stockroom', '1019', '2026-09-22', 'Fatima Ali', 'fatima@cornerstore.example', 'Lahore', 'Mechanical Keyboard', 'Accessories', 89.00, 4, NULL),
    ('demo-stockroom', '1020', '2026-10-05', 'Usman Tariq', 'usman@metrodistributors.example', 'Rawalpindi', 'USB-C Hub', 'Accessories', 49.00, 5, NULL),
    ('demo-stockroom', '1021', '2026-10-17', 'Zainab Malik', 'zainab@fairway-grocers.example', 'Multan', 'Standing Desk', 'Furniture', 349.00, 1, NULL),
    ('demo-stockroom', '1022', '2026-10-30', 'Ayesha Khan', 'ayesha@northstar-retail.example', 'Islamabad', 'Wireless Mouse', 'Accessories', 24.50, 12, NULL),
    ('demo-stockroom', '1023', '2026-11-08', 'Bilal Ahmed', 'bilal@citymart.example', 'Karachi', 'Desk Lamp', 'Furniture', 39.50, 7, 'Accessories: Wireless Mouse x 4 @ 24.50'),
    ('demo-stockroom', '1024', '2026-11-21', 'Fatima Ali', 'fatima@cornerstore.example', 'Lahore', 'Standing Desk', 'Furniture', 349.00, 2, NULL),
    ('demo-stockroom', '1025', '2026-12-04', 'Usman Tariq', 'usman@metrodistributors.example', 'Rawalpindi', 'Mechanical Keyboard', 'Accessories', 89.00, 6, 'Furniture: Laptop Stand x 2 @ 59.00'),
    ('demo-stockroom', '1026', '2026-12-18', 'Zainab Malik', 'zainab@fairway-grocers.example', 'Multan', 'USB-C Hub', 'Accessories', 49.00, 4, NULL);

-- +migrate Down
DROP TABLE IF EXISTS staging.flat_sales;
DROP SCHEMA IF EXISTS staging;
