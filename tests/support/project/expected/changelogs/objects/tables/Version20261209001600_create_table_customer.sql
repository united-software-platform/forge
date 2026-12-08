-- liquibase formatted sql

-- changeset forge:create-table-customer logicalFilePath:changelogs/objects/tables/Version20261209001600_create_table_customer.sql
CREATE TABLE "public"."customer" (
    "id" uuid NOT NULL,
    "birth_date" date NOT NULL,
    "name" text NOT NULL,
    "note" text
);
-- rollback DROP TABLE "public"."customer";
