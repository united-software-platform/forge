// Супервизор запуска (D3): отсоединённый процесс, который переживает
// перезапуск сервера и ведёт один запуск от порождения сеанса до его выхода.
// Пишет журнал (только ход процесса, уведомления и итог, без потока вывода
// моделей и результатов инструментов), пишет запись каждые 30 секунд,
// по вопросу стоп-знака снимает его файлы — buf.yaml и proto/, на стоп-знаках
// 2 и 3 ещё apply-data/ (D16), — по завершающему уведомлению снимает
// apply-data/ проекта, проверяет сигнал остановки и завершает сеанс
// SIGTERM, затем SIGKILL (D19), по выходу сеанса дописывает process-exit
// и удаляет временный файл провайдеров. Сеанс порождается отдельной группой
// процессов — сигнал остановки доходит и до команд процесса; порождение —
// без оболочки из корня forge.

import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { cp, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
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

/** Вопрос стоп-знака из строки escalation-raised: идентификатор вопроса
 *  и номер стоп-знака — по имени агента стоп-знака (D16). */
function stopSignRaised(line: string): { qid: string; stopSign: 1 | 2 | 3 } | undefined {
  if (!line.includes('"eventType":"escalation-raised"')) return undefined;
  try {
    const parsed = JSON.parse(line) as {
      payload?: { payload?: { qid?: unknown; actorName?: unknown } };
    };
    const { qid, actorName } = parsed.payload?.payload ?? {};
    if (typeof qid !== 'string' || typeof actorName !== 'string') return undefined;
    const match = /^Стоп-знак\s?(\d)$/.exec(actorName);
    if (match === null) return undefined;
    const stopSign = Number(match[1]);
    if (stopSign !== 1 && stopSign !== 2 && stopSign !== 3) return undefined;
    return { qid, stopSign };
  } catch {
    return undefined;
  }
}

export interface SuperviseOptions {
  /** Каталог нарядов — .work-orders. */
  readonly workOrdersDir: string;
  /** Корень forge: оттуда порождается сеанс и решаются пути проектов. */
  readonly forgeRoot: string;
  /** Интервал записей супервизора; умолчание 30 с (D3). */
  readonly heartbeatIntervalMs?: number;
  /** Интервал проверки сигнала остановки; умолчание 0,5 с (D19). */
  readonly stopCheckIntervalMs?: number;
  /** Уступка перед SIGKILL после SIGTERM; умолчание 10 с (D19). */
  readonly stopGraceMs?: number;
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
  // Отдельная группа процессов: сигнал остановки доходит и до дочерних
  // команд сеанса — Liquibase и его JVM (D19).
  const child = spawn(commandParts[0], [...commandParts.slice(1), ...launchArguments], {
    cwd: options.forgeRoot,
    env: { ...options.env, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: provider.path },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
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

  // Снимки стоп-знаков: buf.yaml и proto/, на стоп-знаках 2 и 3 ещё
  // apply-data/ — с путями проекта, через промежуточный каталог
  // и переименование (D16). Неудача — запись с ошибкой, итогового каталога
  // не остаётся.
  const stopSnapshotPromises: Promise<void>[] = [];
  const stopSnapshot = async (qid: string, stopSign: 1 | 2 | 3): Promise<void> => {
    const entries = stopSign === 1 ? ['buf.yaml', 'proto'] : ['buf.yaml', 'proto', 'apply-data'];
    const projectDir = resolve(options.forgeRoot, record.arguments.project);
    const finalDir = join(runDir, 'stops', qid);
    const tmpDir = join(runDir, 'stops', `${qid}.tmp`);
    try {
      await rm(tmpDir, { recursive: true, force: true });
      await mkdir(tmpDir, { recursive: true });
      for (const entry of entries) {
        await cp(join(projectDir, entry), join(tmpDir, entry), { recursive: true });
      }
      await mkdir(join(runDir, 'stops'), { recursive: true });
      await rm(finalDir, { recursive: true, force: true });
      await rename(tmpDir, finalDir);
      writeJournal({ supervisor: 'stop-snapshot', ts: Date.now(), question: qid, stopSign });
    } catch (error) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
      writeJournal({ supervisor: 'stop-snapshot', ts: Date.now(), question: qid, stopSign, error: `${error}` });
    }
  };

  let stdoutTail = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdoutTail += chunk.toString('utf8');
    const parts = stdoutTail.split('\n');
    stdoutTail = parts.pop() ?? '';
    for (const line of parts) {
      if (line.trim() === '' || !isJournalLine(line)) continue;
      journal.write(`${line}\n`);
      const raised = stopSignRaised(line);
      if (raised !== undefined) {
        stopSnapshotPromises.push(stopSnapshot(raised.qid, raised.stopSign));
      }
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

  // Сигнал остановки: файл stop.requested в каталоге запуска; найдя —
  // SIGTERM сеансу, через уступку — SIGKILL, обе — группе процессов (D19).
  let stopRequested = false;
  let childExited = false;
  const stopFile = join(runDir, 'stop.requested');
  const stopWatcher = setInterval(() => {
    void (async () => {
      if (stopRequested || childExited) return;
      if ((await stat(stopFile).catch(() => undefined)) === undefined) return;
      stopRequested = true;
      writeJournal({ supervisor: 'stop-requested', ts: Date.now() });
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          // группа процессов могла уже выйти
        }
      }
      setTimeout(() => {
        if (childExited || child.pid === undefined) return;
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // группа процессов уже вышла
        }
      }, options.stopGraceMs ?? 10_000).unref();
    })();
  }, options.stopCheckIntervalMs ?? 500);

  const exitCode = await new Promise<number>((resolveClose) => {
    child.on('error', (error) => {
      stderrLog.write(`не удалось породить сеанс: ${error.message}\n`);
      resolveClose(-1);
    });
    child.on('close', (code) => {
      childExited = true;
      resolveClose(code ?? -1);
    });
  });

  clearInterval(heartbeat);
  clearInterval(stopWatcher);
  if (snapshotPromise === undefined) {
    snapshot();
  }
  await snapshotPromise;
  await Promise.all(stopSnapshotPromises);
  writeJournal({
    supervisor: 'process-exit',
    ts: Date.now(),
    code: exitCode,
    signal: null,
    stopped: stopRequested ? true : undefined,
  });
  await provider.cleanup();
  await new Promise<void>((resolveEnd) => journal.end(() => resolveEnd()));
  stderrLog.end();
}
