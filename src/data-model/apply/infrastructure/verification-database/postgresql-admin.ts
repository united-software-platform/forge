// Реализация порта VerificationDatabase над pg: служебное подключение
// к базе postgres от имени пользователя postgres. Каждая операция открывает
// своё подключение и закрывает его в finally; недоступная служба и
// неподготовленная база — ошибки окружения с текстом сценария шага 2.

import pg from 'pg';
import { EnvironmentError } from '../../../shared/index.ts';
import type { VerificationDatabase } from '../../application/contracts.ts';

export interface PostgresqlAdminConfig {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
}

export class PostgresqlAdminVerificationDatabase implements VerificationDatabase {
  private readonly config: PostgresqlAdminConfig;

  constructor(config: PostgresqlAdminConfig) {
    this.config = config;
  }

  /** Служба отвечает на служебное подключение. */
  async checkConnection(): Promise<void> {
    const client = await this.connectMaintenance();
    try {
      await client.query('SELECT 1');
    } finally {
      await client.end();
    }
  }

  /** Целевая база отвечает на подключение — иначе liquibase останется без адреса. */
  async requireTarget(): Promise<void> {
    const client = new pg.Client({ ...this.config, database: this.config.database });
    try {
      await client.connect();
      await client.query('SELECT 1');
    } catch (error) {
      throw new EnvironmentError(
        `База ${this.config.database} недоступна: выполните подготовку Проверочной базы данных (prepare). Причина: ${reasonOf(error)}`,
      );
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  /** Пересоздание: DROP DATABASE IF EXISTS … WITH (FORCE), затем CREATE DATABASE. */
  async recreate(): Promise<void> {
    await this.drop();
    const client = await this.connectMaintenance();
    try {
      await client.query(`CREATE DATABASE ${this.config.database}`);
    } finally {
      await client.end();
    }
  }

  async drop(): Promise<void> {
    const client = await this.connectMaintenance();
    try {
      await client.query(`DROP DATABASE IF EXISTS ${this.config.database} WITH (FORCE)`);
    } finally {
      await client.end();
    }
  }

  async absent(): Promise<boolean> {
    const client = await this.connectMaintenance();
    try {
      const result = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
        this.config.database,
      ]);
      return result.rowCount === 0;
    } finally {
      await client.end();
    }
  }

  /** Служебное подключение; недоступная служба — ошибка окружения. */
  private async connectMaintenance(): Promise<pg.Client> {
    const client = new pg.Client({ ...this.config, database: 'postgres' });
    try {
      await client.connect();
    } catch (error) {
      await client.end().catch(() => undefined);
      throw new EnvironmentError(
        `Служба PostgreSQL (порт ${this.config.port}) недоступна: поднимите окружение задачей mise run env-up. Причина: ${reasonOf(error)}`,
      );
    }
    return client;
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
