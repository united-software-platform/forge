// Экспортёр комплекта Данных наката (D10, D14): адаптер порта Приложения
// к сценарию «Наката» через его публичный вход — раскладку Данных наката
// контекст «Наряд» не знает. Комплект собирается из снимка запуска один раз
// (промежуточный каталог и переименование) и отдаётся копией в каталог
// внутри разрешённых корней со сверкой контрольных сумм или текстом в ответ.

import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { createApplyDataKitExport } from '../../apply/index.ts';
import type { KitExporter, WorkOrderKit } from '../application/contracts.ts';
import { runDirPath } from './files/store.ts';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Каталог внутри корня: не выше корня и не сам корень. */
function insideRoot(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

export class WorkOrderKitExporter implements KitExporter {
  private readonly workOrdersDir: string;
  private readonly liquibaseLibsDir: string;

  constructor(options: { readonly workOrdersDir: string; readonly liquibaseLibsDir?: string }) {
    this.workOrdersDir = options.workOrdersDir;
    this.liquibaseLibsDir = options.liquibaseLibsDir ?? resolve('liquibase_libs');
  }

  async export(input: {
    readonly workOrderId: string;
    readonly runNumber: number;
    readonly dest: string | undefined;
    readonly destRoots: readonly string[];
  }): Promise<{ status: 'kit'; kit: WorkOrderKit } | { status: 'refused'; reason: string }> {
    const runDir = runDirPath(this.workOrdersDir, input.workOrderId, input.runNumber);
    const snapshotDir = join(runDir, 'apply-data');
    const snapshotStat = await stat(snapshotDir).catch(() => undefined);
    if (snapshotStat?.isDirectory() !== true) {
      return {
        status: 'refused',
        reason: `снимка Данных наката нет: запуск ${input.runNumber} Наряда ${input.workOrderId} не оставил apply-data`,
      };
    }

    // Комплект собирается один раз: промежуточный каталог и переименование.
    const kitDir = join(runDir, 'kit');
    const kitStat = await stat(kitDir).catch(() => undefined);
    if (kitStat?.isDirectory() !== true) {
      const temporary = join(tmpdir(), `forge-kit-${input.workOrderId}-${input.runNumber}-${process.pid}`);
      await rm(temporary, { recursive: true, force: true });
      try {
        const useCase = createApplyDataKitExport({
          resultDir: snapshotDir,
          liquibaseLibsDir: this.liquibaseLibsDir,
          destDir: temporary,
        });
        const output = await useCase.execute({ origin: `Наряд ${input.workOrderId}, запуск ${input.runNumber}` });
        if (output.status !== 'written') {
          return {
            status: 'refused',
            reason: `комплект не собран: нет ${output.status === 'incomplete' ? output.missing : 'пакетов драйвера'}`,
          };
        }
        await rename(temporary, kitDir);
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    }

    const manifest = JSON.parse(await readFile(join(kitDir, 'manifest.json'), 'utf8')) as {
      readonly origin: string;
      readonly files: readonly { readonly path: string; readonly sha256: string; readonly size: number }[];
    };
    const manifestFiles = manifest.files.map((file) => ({
      path: file.path,
      sha256: file.sha256,
      size: file.size,
    }));

    if (input.dest === undefined) {
      // Без каталога — текстовые файлы в ответе; драйвер только записью на диск.
      const textFiles: { path: string; content: string }[] = [];
      for (const file of manifestFiles) {
        if (file.path === 'manifest.json' || file.path.startsWith('liquibase_libs/')) continue;
        textFiles.push({ path: file.path, content: await readFile(join(kitDir, file.path), 'utf8') });
      }
      return {
        status: 'kit',
        kit: { manifestOrigin: manifest.origin, manifestFiles, writtenTo: null, textFiles },
      };
    }

    // Запись в каталог потребителя: внутри разрешённых корней, байт-в-байт,
    // контрольные суммы сверяются с манифестом.
    const dest = resolve(input.dest);
    if (!input.destRoots.some((root) => insideRoot(root, dest))) {
      return { status: 'refused', reason: `каталог комплекта вне разрешённых корней: ${dest}` };
    }
    await mkdir(dest, { recursive: true });
    await cp(kitDir, dest, { recursive: true });
    for (const file of manifestFiles) {
      const bytes = await readFile(join(dest, file.path));
      if (!bytes.equals(await readFile(join(kitDir, file.path)))) {
        return { status: 'refused', reason: `копия разошлась с комплектом: ${file.path}` };
      }
      if (sha256(bytes) !== file.sha256) {
        return { status: 'refused', reason: `контрольная сумма не сошлась: ${file.path}` };
      }
    }
    return {
      status: 'kit',
      kit: { manifestOrigin: manifest.origin, manifestFiles, writtenTo: dest, textFiles: null },
    };
  }
}
