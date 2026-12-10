// Запускатель супервизора (D3): порождает отсоединённый процесс
// cli.ts run <наряд> из корня forge — он переживает перезапуск сервера —
// и ждёт записи process-started в журнале запуска: она несёт идентификатор
// сеанса. Ждёт с пределом: супервизор, не начавший журнал, — ошибка запуска.

import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { WorkOrderRecord } from '../../domain/work-order.ts';
import type { SupervisorLauncher } from '../../application/contracts.ts';
import { runDirPath } from './store.ts';

/** Ожидание записи супервизора о старте. */
const START_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 100;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class FileSupervisorLauncher implements SupervisorLauncher {
  private readonly workOrdersDir: string;
  private readonly forgeRoot: string;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: { readonly workOrdersDir: string; readonly forgeRoot: string; readonly env: NodeJS.ProcessEnv }) {
    this.workOrdersDir = options.workOrdersDir;
    this.forgeRoot = options.forgeRoot;
    this.env = options.env;
  }

  async launch(record: WorkOrderRecord): Promise<{ sessionId: string }> {
    const child = spawn(process.execPath, ['src/data-model/work-orders/cli.ts', 'run', record.id], {
      cwd: this.forgeRoot,
      env: { ...this.env, WORK_ORDERS_DIR: this.workOrdersDir },
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    const journalPath = join(runDirPath(this.workOrdersDir, record.id, record.runNumber), 'stream.ndjson');
    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      const text = await readFile(journalPath, 'utf8').catch(() => '');
      for (const line of text.split('\n')) {
        if (!line.includes('"supervisor":"process-started"')) continue;
        try {
          const parsed = JSON.parse(line) as { sessionId?: unknown };
          if (typeof parsed.sessionId === 'string' && parsed.sessionId !== '') {
            return { sessionId: parsed.sessionId };
          }
        } catch {
          // недописанная строка — прочитается целиком в следующем проходе
        }
      }
      if (Date.now() >= deadline) {
        throw new Error(`супервизор запуска ${record.runNumber} Наряда ${record.id} не начал журнал за ${START_TIMEOUT_MS / 1000} с`);
      }
      await delay(POLL_INTERVAL_MS);
    }
  }
}
