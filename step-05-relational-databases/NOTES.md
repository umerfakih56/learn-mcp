# Step 05: Relational Databases and Normal Forms with Neon

**Live MCP URL:** https://learn-mcp-step-05.umerfakih.workers.dev/mcp

## 1. Normalization walkthrough

### Starting point: Flat sales table

The original `staging.flat_sales` table stores sales information in a flat structure. Customer and product details repeat across multiple rows.

It also contains a `line_items` column that can store multiple products in one text cell.

This design causes three anomalies:

- **Update anomaly:** Ayesha Khan's city appears as Lahore in earlier rows and Islamabad in later rows.
- **Insert anomaly:** A new customer or product cannot be stored independently without an order.
- **Delete anomaly:** Deleting the only row containing Laptop Stand would also lose its product information.

### First Normal Form (1NF)

**Rule:** Every cell must contain one atomic value. There must be no repeating groups.

**Problem:** The `line_items` column can contain multiple products, quantities and prices in one text cell.

**Solution:** Migration `002_1nf.sql` creates `staging.flat_sales_1nf`. It expands packed products into separate rows, using `line_no` to identify each order line.

Each row now represents one product line, with one value per column.

### Second Normal Form (2NF)

**Rule:** Every non-key column must depend on the whole primary key, not just part of it.

**Problem:** The 1NF table has the composite primary key `(org_id, order_id, line_no)`.

However, `order_date`, `customer_name`, `customer_email` and `customer_city` depend on `(org_id, order_id)`, not on the complete key including `line_no`.

**Solution:** Migration `003_2nf.sql` separates the data into:

- `staging.orders_2nf`: one row per order, containing order date and customer details.
- `staging.order_items_2nf`: one row per product line, containing product details, price and quantity.

A foreign key connects order items to their order using `(org_id, order_id)`.

### Third Normal Form (3NF)

**Rule:** Non-key columns must depend on the key, the whole key and nothing but the key. A non-key column should not depend on another non-key column.

**Problem:** Product and category information repeats in order lines. Customer details also repeat across orders.

**Solution:** Migration `004_3nf.sql` creates five normalized tables:

- `customers`: stores customer name, email and city.
- `categories`: stores category names.
- `products`: stores product name, category and current list price.
- `orders`: stores the customer reference and order date.
- `order_items`: stores the products sold, quantities and sale prices.

Composite primary and foreign keys include `org_id`, preventing records from one company from referencing another company's records.

The schema also uses NOT NULL, CHECK and UNIQUE constraints to protect data integrity.

**Intentional exception:** `order_items.unit_price` is retained as a deliberate copy. It records the price at the time of sale. If `products.list_price` changes later, historical sales must retain their original price.

## 2. Entity Relationship Diagram

```mermaid
erDiagram
    CUSTOMERS {
        text org_id PK
        text customer_id PK
        text full_name
        text email
        text city
    }

    CATEGORIES {
        text org_id PK
        text category_id PK
        text name
    }

    PRODUCTS {
        text org_id PK
        text product_id PK
        text name
        text category_id FK
        numeric list_price
    }

    ORDERS {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
    }

    ORDER_ITEMS {
        text org_id PK
        text order_id PK,FK
        integer line_no PK
        text product_id FK
        integer quantity
        numeric unit_price
    }

    CUSTOMERS ||--o{ ORDERS : places
    CATEGORIES ||--o{ PRODUCTS : contains
    ORDERS ||--|{ ORDER_ITEMS : contains
    PRODUCTS ||--o{ ORDER_ITEMS : appears_in
```

All relationships include org_id in their foreign keys, so one company's records cannot reference another company's records.

## 3. Reflection

- What I learned: I learned how to normalize a database from 1NF to 3NF and how primary keys, foreign keys and org_id help protect company data.
- What was difficult and how I overcame it: Connecting Neon, Cloudflare D1 and authentication was challenging. I overcame problems by checking configurations, reading errors and testing each step.
- What I will learn next on my own: I want to learn more about deploying secure MCP servers and connecting AI agents to real databases.
