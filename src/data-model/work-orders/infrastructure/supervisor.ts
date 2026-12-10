// Супервизор запуска (D3): отсоединённый процесс, который переживает
// перезапуск сервера и делает ровно четыре вещи — ведёт журнал (только ход
// процесса, уведомления и итог, без потока вывода моделей и результатов
// инструментов), пишет запись каждые 30 секунд, по завершающему уведомлению
// снимает apply-data/ проекта, по выходу сеанса дописывает process-exit
// и удаляет временный файл провайдеров. Порождение сеанса — без оболочки
// из корня forge.

import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { cp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { FileWorkOrderStore, runDirPath } from './files/store.ts';
import { sessionContract, sessionLaunchArguments, writeProviderFile, zcodeCommandParts } from './zcode/session.ts';

/** Типы строк вывода сеанса, которые хранит журнал (D3). */
function isJournalLine(line: string): boolean {
  return line.includes('"type":"workflow.run.progress"') || line.includes('"type":"turn.started"');
}

/** Завершающее уведомление — итог запуска (D4). */
function isTerminalNotification(line: string): boolean {
  if (!line.includes('"type":"turn.started"')) return false;
  if (!line.includes('"workflowNotification"')) return false;
  try {
    const parsed = JSON.parse(line) as {
      payload?: { originMeta?: { workflowNotification?: { kind?: string } } };
    };
    return parsed.payload?.originMeta?.workflowNotification?.kind === 'terminal';
  } catch {
    return false;
  }
}

export interface SuperviseOptions {
  /** Каталог нарядов — .work-orders. */
  readonly workOrdersDir: string;
  /** Корень forge: оттуда порождается сеанс и решаются пути проектов. */
  readonly forgeRoot: string;
  /** Интервал записей супервизора; умолчание 30 с (D3). */
  readonly heartbeatIntervalMs?: number;
  /** Окружение: команда Agent CLI и конфигурация модели (D12). */
  readonly env: NodeJS.ProcessEnv;
  /** Каталог временных файлов провайдеров — подставной в тестах. */
  readonly providerTmpDir?: string;
}

/** Ведёт один запуск Наряда от порождения сеанса до его выхода. */
export async function supervise(workOrderId: string, options: SuperviseOptions): Promise<void> {
  const store = new FileWorkOrderStore(options.workOrdersDir);
  const record = await store.load(workOrderId);
  if (record === undefined) {
    process.stderr.write(`Наряда нет: ${workOrderId}\n`);
    process.exit(2);
  }

  const runDir = runDirPath(options.workOrdersDir, workOrderId, record.runNumber);
  await mkdir(join(runDir, 'decisions'), { recursive: true });
  const journal = createWriteStream(join(runDir, 'stream.ndjson'), { flags: 'a' });
  const stderrLog = createWriteStream(join(runDir, 'stderr.log'), { flags: 'a' });
  const writeJournal = (value: unknown): void => {
    journal.write(`${JSON.stringify(value)}\n`);
  };

  // Контракт и файл провайдеров: токен живёт только во время запуска.
  await writeFile(join(runDir, 'session-contract.md'), sessionContract(record), 'utf8');
  const provider = await writeProviderFile(options.env, options.providerTmpDir);

  const commandParts = zcodeCommandParts(options.env);
  const launchArguments = sessionLaunchArguments(record, options.forgeRoot);
  const child = spawn(commandParts[0], [...commandParts.slice(1), ...launchArguments], {
    cwd: options.forgeRoot,
    env: { ...options.env, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: provider.path },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  writeJournal({ supervisor: 'process-started', ts: Date.now(), pid: child.pid, sessionId: String(child.pid) });

  let terminalSeen = false;
  let snapshotPromise: Promise<void> | undefined;
  const snapshot = async (): Promise<void> => {
    if (snapshotPromise !== undefined || !terminalSeen) return;
    // Один снимок на запуск; обещание хранится, чтобы выход сеанса ждал его.
    snapshotPromise = (async () => {
    const projectApplyData = resolve(options.forgeRoot, record.arguments.project, 'apply-data');
    const statInfo = await stat(projectApplyData).catch(() => undefined);
    if (statInfo?.isDirectory() === true) {
      const target = join(runDir, 'apply-data');
      await rm(target, { recursive: true, force: true });
      await cp(projectApplyData, target, { recursive: true });
    }
    writeJournal({ supervisor: 'snapshot', ts: Date.now() });
    })();
  };

  let stdoutTail = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdoutTail += chunk.toString('utf8');
    const parts = stdoutTail.split('\n');
    stdoutTail = parts.pop() ?? '';
    for (const line of parts) {
      if (line.trim() === '' || !isJournalLine(line)) continue;
      journal.write(`${line}\n`);
      if (isTerminalNotification(line)) {
        terminalSeen = true;
        snapshot();
      }
    }
  });
  child.stderr.on('data', (chunk: Buffer) => stderrLog.write(chunk));

  const heartbeat = setInterval(() => {
    writeJournal({ supervisor: 'heartbeat', ts: Date.now() });
  }, options.heartbeatIntervalMs ?? 30_000);

  const exitCode = await new Promise<number>((resolveClose) => {
    child.on('error', (error) => {
      stderrLog.write(`не удалось породить сеанс: ${error.message}\n`);
      resolveClose(-1);
    });
    child.on('close', (code) => resolveClose(code ?? -1));
  });

  clearInterval(heartbeat);
  if (snapshotPromise === undefined) {
    snapshot();
  }
  await snapshotPromise;
  writeJournal({ supervisor: 'process-exit', ts: Date.now(), code: exitCode, signal: null });
  await provider.cleanup();
  await new Promise<void>((resolveEnd) => journal.end(() => resolveEnd()));
  stderrLog.end();
}
