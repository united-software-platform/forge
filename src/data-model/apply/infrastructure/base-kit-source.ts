// Чтение базового комплекта: changeset changelogs/objects/**.sql — то, что
// уже сгенерировано к базовой Версии модели; материал для Наката в Проверочную
// базу данных — корневой changelog и Index JSON. Файлы читаются целиком;
// разбор — Домен. Неполный комплект — ошибка окружения до обращения к службам.

import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { EnvironmentError } from '../../shared/index.ts';
import type { BaseKitMaterial, BaseKitSource, IndexFile } from '../application/contracts.ts';
import type { ChangesetFile } from '../domain/generated-changesets.ts';

export class DirectoryBaseKitSource implements BaseKitSource {
  private readonly baseKitDir: string;

  constructor(baseKitDir: string) {
    this.baseKitDir = baseKitDir;
  }

  async read(): Promise<readonly ChangesetFile[]> {
    const objectsDir = join(this.baseKitDir, 'changelogs', 'objects');
    return walkSql(objectsDir, objectsDir);
  }
}

/** Материал базового комплекта для подготовки Проверочной базы данных:
 *  корневой changelog обязан быть — неполный комплект — ошибка окружения. */
export class DirectoryBaseKitMaterial {
  private readonly baseKitDir: string;

  constructor(baseKitDir: string) {
    this.baseKitDir = baseKitDir;
  }

  async read(): Promise<BaseKitMaterial> {
    const changelogFile = join(this.baseKitDir, 'changelogs', 'root-changelog.xml');
    const changelogStat = await stat(changelogFile).catch(() => undefined);
    if (changelogStat?.isFile() !== true) {
      throw new EnvironmentError(
        `базовый комплект неполон: нет changelogs/root-changelog.xml (${this.baseKitDir})`,
      );
    }
    const indices: IndexFile[] = [];
    const opensearchDir = join(this.baseKitDir, 'opensearch');
    const opensearchStat = await stat(opensearchDir).catch(() => undefined);
    if (opensearchStat?.isDirectory() === true) {
      for (const entry of (await readdir(opensearchDir)).sort()) {
        if (!entry.endsWith('.json')) continue;
        indices.push({
          name: entry.replace(/\.json$/, ''),
          body: await readFile(join(opensearchDir, entry), 'utf8'),
        });
      }
    }
    return { changelogFile, indices };
  }
}

async function walkSql(root: string, dir: string): Promise<ChangesetFile[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: ChangesetFile[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkSql(root, full)));
    } else if (entry.isFile() && entry.name.endsWith('.sql')) {
      files.push({
        path: `changelogs/objects/${relativeSqlPath(root, full)}`,
        content: await readFile(full, 'utf8'),
      });
    }
  }
  return files;
}

function relativeSqlPath(root: string, full: string): string {
  return full.slice(root.length + 1).split('\\').join('/');
}
