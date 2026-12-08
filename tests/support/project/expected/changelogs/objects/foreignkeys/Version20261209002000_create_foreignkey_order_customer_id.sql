-- liquibase formatted sql

-- changeset forge:add-foreign-key-order-customer_id logicalFilePath:changelogs/objects/foreignkeys/Version20261209002000_create_foreignkey_order_customer_id.sql
ALTER TABLE "public"."order" ADD CONSTRAINT "fk_order_customer_id" FOREIGN KEY ("customer_id") REFERENCES "public"."customer" ("id");
-- rollback ALTER TABLE "public"."order" DROP CONSTRAINT "fk_order_customer_id";
