-- liquibase formatted sql

-- changeset forge:add-primary-key-customer logicalFilePath:changelogs/objects/primarykeys/Version20261209001800_create_primarykey_customer.sql
ALTER TABLE "public"."customer" ADD CONSTRAINT "pk_customer" PRIMARY KEY ("id");
-- rollback ALTER TABLE "public"."customer" DROP CONSTRAINT "pk_customer";
