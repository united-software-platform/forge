-- liquibase formatted sql

-- changeset forge:create-enum-order_status logicalFilePath:changelogs/objects/types/Version20261209001500_create_type_order_status.sql
CREATE TYPE "order_status" AS ENUM ('ORDER_STATUS_NEW', 'ORDER_STATUS_PAID');
-- rollback DROP TYPE "order_status";
