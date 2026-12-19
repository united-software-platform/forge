// Чтение состояния проекта для init: есть ли buf.yaml, каталог proto/
// и forge.yaml в корне моделируемого проекта (D9) — и идентичность модуля
// из записи рабочего каталога .forge-work.json, которую пишет открытие
// Изменения модели операции «Версионирование». Записи нет или она не
// читается — идентичности нет; formation откажет с подсказкой об open.

import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProjectState, ProjectStateReader, WorkingCopyIdentity } from '../application/contracts.ts';

/** Имя записи рабочего каталога — в корне моделируемого проекта. */
const RECORD_FILE = '.forge-work.json';

export class FsProjectStateReader implements ProjectStateReader {
  private readonly projectDir: string;

  constructor(projectDir: string) {
    this.projectDir = projectDir;
  }

  async read(): Promise<ProjectState> {
    const protoDir = join(this.projectDir, 'proto');
    const identity = await readIdentity(join(this.projectDir, RECORD_FILE));
    return {
      hasBufYaml: existsSync(join(this.projectDir, 'buf.yaml')),
      hasProtoDir: existsSync(protoDir) && statSync(protoDir).isDirectory(),
      hasForgeYaml: existsSync(join(this.projectDir, 'forge.yaml')),
      ...(identity === undefined ? {} : { identity }),
    };
  }
}

/** Проект и модель из записи; нечитаемая или неполная запись — undefined. */
async function readIdentity(recordPath: string): Promise<WorkingCopyIdentity | undefined> {
  const content = await readFile(recordPath, 'utf8').catch((): undefined => undefined);
  if (content === undefined) {
    return undefined;
  }
  try {
    const record = JSON.parse(content) as { project?: unknown; model?: unknown };
    if (typeof record.project !== 'string' || record.project === '' || typeof record.model !== 'string' || record.model === '') {
      return undefined;
    }
    return { project: record.project, model: record.model };
  } catch {
    return undefined;
  }
}
