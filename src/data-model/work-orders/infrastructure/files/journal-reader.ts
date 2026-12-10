// Чтение журнала запуска со смещения (D3): файл runs/<номер>/stream.ndjson
// читается с байтового смещения свёртки, переводятся только целые строки —
// недописанный хвост не читается и остаётся следующему дочитыванию.
// Перевод строк — переводчиком вывода сеанса: формат знает только он.

import { open } from 'node:fs/promises';
import type { WorkOrderRecord } from '../../domain/work-order.ts';
import type { JournalReader, JournalTail, TranslatedLine } from '../../application/contracts.ts';
import { runDirPath } from './store.ts';
import { translateJournalLine } from '../stream-translator.ts';

export class FileJournalReader implements JournalReader {
  private readonly workOrdersDir: string;

  constructor(workOrdersDir: string) {
    this.workOrdersDir = workOrdersDir;
  }

  async read(record: WorkOrderRecord): Promise<JournalTail> {
    const journalPath = `${runDirPath(this.workOrdersDir, record.id, record.runNumber)}/stream.ndjson`;
    const file = await open(journalPath, 'r').catch(() => undefined);
    if (file === undefined) {
      return { records: [], endOffset: record.foldOffset };
    }
    try {
      const { size } = await file.stat();
      const length = Math.max(0, size - record.foldOffset);
      if (length === 0) {
        return { records: [], endOffset: record.foldOffset };
      }
      const buffer = Buffer.alloc(length);
      await file.read(buffer, 0, length, record.foldOffset);
      const text = buffer.toString('utf8');
      // Только целые строки: недописанный хвост остаётся журналу.
      const complete = text.endsWith('\n') ? text.slice(0, -1) : text.slice(0, text.lastIndexOf('\n') + 1);
      const lines = complete === '' ? [] : complete.split('\n');

      const records: TranslatedLine[] = [];
      for (const line of lines) {
        if (line.trim() === '') continue;
        records.push(
          translateJournalLine(line, { runId: record.harnessRunId, sessionId: record.harnessSessionId }),
        );
      }
      return { records, endOffset: record.foldOffset + Buffer.byteLength(complete, 'utf8') };
    } finally {
      await file.close();
    }
  }
}
