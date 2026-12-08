-- liquibase formatted sql

-- changeset forge:add-primary-key-order logicalFilePath:changelogs/objects/primarykeys/Version20261209001900_create_primarykey_order.sql
ALTER TABLE "public"."order" ADD CONSTRAINT "pk_order" PRIMARY KEY ("id");
-- rollback ALTER TABLE "public"."order" DROP CONSTRAINT "pk_order";
