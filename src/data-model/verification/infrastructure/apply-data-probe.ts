// Адаптер порта ApplyDataProbe — Anti-Corruption Layer над публичным входом
// «Наката» [DDD-025..026]: репетиция применения собирается фабрикой
// createApplyRehearsal, типы «Наката» наружу не проникают. Здесь же
// реализация порта вывода на потоках процесса команды.

import { createApplyRehearsal } from '../../apply/index.ts';
import type { ApplyRehearsal } from '../../apply/index.ts';
import type {
  ApplyDataProbe,
  ApplyIndexFile,
  CheckApplyDataReporter,
  MigrationPreview,
} from '../application/contracts.ts';

export interface ApplyDataProbeOptions {
  readonly projectDir: string;
  readonly database: string;
  readonly indexPrefix: string;
  readonly env: NodeJS.ProcessEnv;
  readonly reporter: CheckApplyDataReporter;
}

export class ApplyDataProbeAdapter implements ApplyDataProbe {
  private readonly rehearsal: ApplyRehearsal;

  constructor(options: ApplyDataProbeOptions) {
    this.rehearsal = createApplyRehearsal({
      projectDir: options.projectDir,
      database: options.database,
      indexPrefix: options.indexPrefix,
      env: options.env,
      output: { out: (text) => options.reporter.out(text), err: (text) => options.reporter.err(text) },
    });
  }

  async requireDatabase(): Promise<void> {
    await this.rehearsal.requireDatabase();
  }

  async previewMigrations(): Promise<MigrationPreview> {
    return this.rehearsal.previewMigrations();
  }

  async listIndices(): Promise<readonly string[]> {
    return this.rehearsal.listIndices();
  }

  async readIndexFiles(): Promise<readonly ApplyIndexFile[]> {
    return this.rehearsal.readIndexFiles();
  }

  async readMappingFiles(): Promise<readonly ApplyIndexFile[]> {
    return this.rehearsal.readMappingFiles();
  }
}

/** Вывод Сверки 2 на потоки процесса команды. */
export class ProcessCheckApplyDataReporter implements CheckApplyDataReporter {
  out(text: string): void {
    process.stdout.write(text);
  }

  err(text: string): void {
    process.stderr.write(text);
  }
}
