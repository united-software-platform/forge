// Репозиторий записи Наряда (CQRS-001..002): агрегат целиком в order.json
// через временный файл и переименование — читатель не видит недописанную
// запись; редакция сверяется с хранимой: одновременные записи не затирают
// друг друга (D2).

import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { WorkOrder } from '../../domain/work-order.ts';
import type { WorkOrderRepository } from '../../domain/work-order-repository.ts';
import { WorkOrderRevisionConflict } from '../../application/contracts.ts';
import { FileWorkOrderStore, orderJsonPath } from './store.ts';

export class FileWorkOrderRepository implements WorkOrderRepository {
  private readonly store: FileWorkOrderStore;
  private readonly workOrdersDir: string;

  constructor(workOrdersDir: string) {
    this.workOrdersDir = workOrdersDir;
    this.store = new FileWorkOrderStore(workOrdersDir);
  }

  async save(order: WorkOrder): Promise<void> {
    const target = orderJsonPath(this.workOrdersDir, order.id);
    const existing = await this.store.load(order.id);
    if (existing !== undefined && existing.revision !== order.revision) {
      throw new WorkOrderRevisionConflict(
        `редакция записи Наряда ${order.id} разошлась: хранимая ${existing.revision}, ожидаемая ${order.revision}`,
      );
    }

    const record = order.toRecord();
    const revision = record.revision + 1;
    await mkdir(dirname(target), { recursive: true });
    const temporary = join(dirname(target), `.order.json.${randomBytes(4).toString('hex')}.tmp`);
    await writeFile(temporary, `${JSON.stringify({ ...record, revision }, null, 2)}\n`, 'utf8');
    try {
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    order.adoptRevision(revision);
  }
}
