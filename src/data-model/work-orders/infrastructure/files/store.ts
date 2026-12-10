// Хранилище Наряда — чтение каталога нарядов (CQRS-003..004): записи
// order.json целиком, без изменяющих операций. Источник истины — каталог
// наряда (D2): любые клиенты и перезапуски читают одно и то же.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { WorkOrderRecord } from '../../domain/work-order.ts';
import type { WorkOrderStore } from '../../application/contracts.ts';

/** Путь записи Наряда в каталоге нарядов. */
export function orderJsonPath(workOrdersDir: string, workOrderId: string): string {
  return join(workOrdersDir, workOrderId, 'order.json');
}

/** Каталог запуска Наряда: runs/<номер>. */
export function runDirPath(workOrdersDir: string, workOrderId: string, runNumber: number): string {
  return join(workOrdersDir, workOrderId, 'runs', String(runNumber));
}

async function readRecord(path: string): Promise<WorkOrderRecord | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
  return JSON.parse(text) as WorkOrderRecord;
}

export class FileWorkOrderStore implements WorkOrderStore {
  private readonly workOrdersDir: string;

  constructor(workOrdersDir: string) {
    this.workOrdersDir = workOrdersDir;
  }

  async list(): Promise<readonly WorkOrderRecord[]> {
    const entries = await readdir(this.workOrdersDir, { withFileTypes: true }).catch(() => []);
    const records: WorkOrderRecord[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const record = await readRecord(orderJsonPath(this.workOrdersDir, entry.name));
      if (record !== undefined) {
        records.push(record);
      }
    }
    return records;
  }

  async load(id: string): Promise<WorkOrderRecord | undefined> {
    return readRecord(orderJsonPath(this.workOrdersDir, id));
  }
}
