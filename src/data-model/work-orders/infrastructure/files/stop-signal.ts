// Сигнал остановки (D19): файл runs/<номер>/stop.requested — записывается
// через временный файл и переименование; остальное делает супервизор.
// Выход сеанса ждётся по записи process-exit в журнале запуска — журнал
// читается переводчиком (D4), смещение ведёт сам сигнал.

import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { StopSignal } from '../../application/contracts.ts';
import { runDirPath } from './store.ts';
import { readTranslatedJournal } from './journal-reader.ts';

/** Пауза между проверками журнала — выход сеанса ждётся опросом. */
const EXIT_POLL_INTERVAL_MS = 250;

export class FileStopSignal implements StopSignal {
  private readonly workOrdersDir: string;

  constructor(workOrdersDir: string) {
    this.workOrdersDir = workOrdersDir;
  }

  async request(workOrderId: string, runNumber: number): Promise<void> {
    const signalPath = join(runDirPath(this.workOrdersDir, workOrderId, runNumber), 'stop.requested');
    await mkdir(dirname(signalPath), { recursive: true }).catch(() => undefined);
    const tmpPath = `${signalPath}.tmp`;
    await writeFile(tmpPath, '');
    await rename(tmpPath, signalPath);
  }

  async awaitExited(workOrderId: string, runNumber: number, limitMs: number): Promise<boolean> {
    const journalPath = join(runDirPath(this.workOrdersDir, workOrderId, runNumber), 'stream.ndjson');
    const deadline = Date.now() + limitMs;
    let offset = 0;
    for (;;) {
      const tail = await readTranslatedJournal(journalPath, offset, { runId: null, sessionId: null });
      offset = tail.endOffset;
      if (tail.records.some((record) => record.event?.type === 'process-exited')) {
        return true;
      }
      if (Date.now() >= deadline) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, EXIT_POLL_INTERVAL_MS));
    }
  }
}
