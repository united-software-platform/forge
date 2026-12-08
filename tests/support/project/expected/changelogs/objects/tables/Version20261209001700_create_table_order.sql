-- liquibase formatted sql

-- changeset forge:create-table-order logicalFilePath:changelogs/objects/tables/Version20261209001700_create_table_order.sql
CREATE TABLE "public"."order" (
    "id" uuid NOT NULL,
    "created_at" timestamptz NOT NULL,
    "customer_id" uuid NOT NULL,
    "note" text,
    "status" order_status NOT NULL
);
-- rollback DROP TABLE "public"."order";
