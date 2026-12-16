// Реализация порта Migrations: запуск liquibase процессом без оболочки
// из корня forge — иначе Liquibase 5 не находит пакеты PostgreSQL
// в liquibase_libs/. Changelog передаётся путём относительно корня.
// Окружение дочернего процесса — копия окружения команды: пароль уходит
// только переменной LIQUIBASE_COMMAND_PASSWORD, секреты PostgreSQL
// и OpenSearch дочернему процессу не передаются. Вывод печатается
// в порт вывода по мере появления и собирается целиком.

import { spawn } from 'node:child_process';
import { join, relative } from 'node:path';
import { EnvironmentError } from '../../../shared/index.ts';
import type { MigrationCommand, Migrations, RunOutput } from '../../application/contracts.ts';
import type { MigrationRun } from '../../domain/migration-failure.ts';

export interface LiquibaseMigrationsConfig {
  /** Корень forge — каталог запуска Liquibase. */
  readonly forgeRoot: string;
  /** Каталог моделируемого проекта с apply-data/. */
  readonly projectDir: string;
  /** Корневой changelog базового комплекта — когда вызов его касается;
   *  без него — корневой changelog Данных наката каталога проекта. */
  readonly baseKitChangelogPath?: string;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
  readonly output: RunOutput;
}

/** Путь корневого changelog Данных наката каталога проекта. */
export function rootChangelogPath(projectDir: string): string {
  return join(projectDir, 'apply-data', 'changelogs', 'root-changelog.xml');
}

export class LiquibaseMigrations implements Migrations {
  private readonly config: LiquibaseMigrationsConfig;

  constructor(config: LiquibaseMigrationsConfig) {
    this.config = config;
  }

  run(command: MigrationCommand, options?: { readonly baseKit?: boolean }): Promise<MigrationRun> {
    // Liquibase 5 разрешает changelog-file относительно каталога запуска.
    const changelog = options?.baseKit === true && this.config.baseKitChangelogPath !== undefined
      ? this.config.baseKitChangelogPath
      : rootChangelogPath(this.config.projectDir);
    const changelogFile = relative(this.config.forgeRoot, changelog);
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      LIQUIBASE_COMMAND_PASSWORD: this.config.password,
    };
    delete childEnv.POSTGRES_PASSWORD;
    delete childEnv.OPENSEARCH_ADMIN_PASSWORD;
    return new Promise<MigrationRun>((resolveRun) => {
      let output = '';
      const collect = (chunk: Buffer): void => {
        output += chunk.toString();
      };
      const child = spawn(
        'liquibase',
        [
          command,
          `--changelog-file=${changelogFile}`,
          `--url=jdbc:postgresql://${this.config.host}:${this.config.port}/${this.config.database}`,
          `--username=${this.config.user}`,
        ],
        { cwd: this.config.forgeRoot, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      child.stdout.on('data', (chunk: Buffer) => {
        this.config.output.out(chunk.toString());
        collect(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        this.config.output.err(chunk.toString());
        collect(chunk);
      });
      child.on('error', (error) => {
        throw new EnvironmentError(`Не удалось запустить liquibase: ${error.message}`);
      });
      child.on('close', (code) => resolveRun({ code: code ?? -1, output }));
    });
  }
}
