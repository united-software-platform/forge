// Создание модуля новой модели (D9): buf.yaml без зависимостей, forge.yaml,
// копия google/type/date.proto из ресурса модуля и model.proto в каталоге
// пакета. Существующий forge.yaml не трогается; removeCreated удаляет
// созданные файлы и опустевшие каталоги до корня проекта.

import { existsSync } from 'node:fs';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ModuleScaffold } from '../domain/draft-writer.ts';
import { modelFileHeader } from './proto-file-editor.ts';

const SCAFFOLD_DIR = join(import.meta.dirname, 'scaffold');

const BUF_YAML = `version: v2
modules:
  - path: proto
  - path: vendor/googleapis
lint:
  use:
    - MINIMAL
breaking:
  use:
    - FILE
`;

const FORGE_YAML = `targets:
  postgresql:
    schema: public
  opensearch:
    index_prefix: ""
`;

const DATE_PROTO = 'vendor/googleapis/google/type/date.proto';

export class ScaffoldWriter {
  private readonly projectDir: string;

  constructor(projectDir: string) {
    this.projectDir = projectDir;
  }

  async createModule(scaffold: ModuleScaffold): Promise<readonly string[]> {
    const created: string[] = [];

    await mkdir(this.projectDir, { recursive: true });

    const bufYaml = join(this.projectDir, 'buf.yaml');
    if (!existsSync(bufYaml)) {
      await writeFile(bufYaml, BUF_YAML, 'utf8');
      created.push('buf.yaml');
    }

    const forgeYaml = join(this.projectDir, 'forge.yaml');
    if (!existsSync(forgeYaml)) {
      await writeFile(forgeYaml, FORGE_YAML, 'utf8');
      created.push('forge.yaml');
    }

    const dateProto = join(this.projectDir, DATE_PROTO);
    await mkdir(dirname(dateProto), { recursive: true });
    await copyFile(join(SCAFFOLD_DIR, 'date.proto'), dateProto);
    created.push(DATE_PROTO);

    const segments = scaffold.packageName.split('.').join('/');
    const modelPath = `proto/${segments}/model.proto`;
    const modelFile = join(this.projectDir, modelPath);
    await mkdir(dirname(modelFile), { recursive: true });
    await writeFile(modelFile, modelFileHeader(scaffold.packageName), 'utf8');
    created.push(modelPath);

    return created;
  }

  async removeCreated(paths: readonly string[]): Promise<void> {
    const dirs = new Set<string>();
    for (const path of paths) {
      await rm(join(this.projectDir, path), { force: true });
      dirs.add(dirname(path));
    }
    for (const dir of dirs) {
      await removeEmptyDirs(join(this.projectDir, dir), this.projectDir);
    }
  }
}

/** Удаляет каталог и его опустевших родителей — до корня проекта, не включая его. */
async function removeEmptyDirs(dir: string, stopAt: string): Promise<void> {
  let current = dir;
  while (current.startsWith(stopAt) && current !== stopAt) {
    const entries = await (await import('node:fs/promises')).readdir(current);
    if (entries.length > 0) return;
    await rm(current, { recursive: true });
    current = dirname(current);
  }
}
