// Читатель файлов стоп-знака (D16..D17): снимок каталога запуска
// runs/<номер>/stops/<вопрос>/ — файлы черновика (buf.yaml, proto/) и
// Данных наката (apply-data/), с путями относительно каталога проекта,
// содержимым, контрольными суммами и размерами. Недописанный снимок
// (промежуточный каталог) не читается. Снимка нет — отказ с причиной
// из журнала: запись stop-snapshot с ошибкой съёмки.

import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { StopSignFilesReader } from '../../application/contracts.ts';
import type { StopSignFile } from '../../domain/work-order-repository.ts';
import { runDirPath } from './store.ts';

/** Файлы снимка: пути относительно корня снимка, по порядку имён. */
async function listSnapshotFiles(root: string, current = root, acc: string[] = []): Promise<string[]> {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    if (entry.isDirectory()) {
      await listSnapshotFiles(root, path, acc);
    } else if (entry.isFile()) {
      acc.push(relative(root, path));
    }
  }
  return acc.sort();
}

/** Причина отказа из журнала запуска: запись stop-snapshot с ошибкой
 *  съёмки — снимок не сделан; записи нет — снимок не снимался. */
async function snapshotFailureReason(runDir: string, questionId: string): Promise<string> {
  let journal: string;
  try {
    journal = await readFile(join(runDir, 'stream.ndjson'), 'utf8');
  } catch {
    return 'снимок стоп-знака не сделан: журнала запуска нет';
  }
  for (const line of journal.split('\n')) {
    if (!line.includes('"supervisor":"stop-snapshot"')) continue;
    try {
      const record = JSON.parse(line) as { question?: string; error?: string };
      if (record.question !== questionId) continue;
      if (typeof record.error === 'string') {
        return `снимок стоп-знака не сделан: ${record.error}`;
      }
      return 'снимок стоп-знака не сделан';
    } catch {
      // строка не разобралась — следующая запись журнала
    }
  }
  return 'снимок стоп-знака не сделан: вопрос не поднимался или съёмка не начиналась';
}

export class FileStopSignFilesReader implements StopSignFilesReader {
  private readonly workOrdersDir: string;

  constructor(workOrdersDir: string) {
    this.workOrdersDir = workOrdersDir;
  }

  async read(input: {
    readonly workOrderId: string;
    readonly runNumber: number;
    readonly questionId: string;
  }): Promise<
    | { readonly status: 'files'; readonly draft: readonly StopSignFile[]; readonly applyData: readonly StopSignFile[] }
    | { readonly status: 'refused'; readonly reason: string }
  > {
    const runDir = runDirPath(this.workOrdersDir, input.workOrderId, input.runNumber);
    // Итоговый каталог появляется только готовым — промежуточный (недописанный
    // снимок) под этим именем не живёт.
    const snapshotDir = join(runDir, 'stops', input.questionId);
    const statInfo = await stat(snapshotDir).catch(() => undefined);
    if (statInfo?.isDirectory() !== true) {
      return { status: 'refused', reason: await snapshotFailureReason(runDir, input.questionId) };
    }

    const draft: StopSignFile[] = [];
    const applyData: StopSignFile[] = [];
    for (const path of await listSnapshotFiles(snapshotDir)) {
      const content = await readFile(join(snapshotDir, path), 'utf8');
      const file: StopSignFile = {
        path,
        sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
        size: Buffer.byteLength(content, 'utf8'),
        content,
      };
      if (path.startsWith(`apply-data${sep}`)) {
        applyData.push(file);
      } else {
        draft.push(file);
      }
    }
    return { status: 'files', draft, applyData };
  }
}
