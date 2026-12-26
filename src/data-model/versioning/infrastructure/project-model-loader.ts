// Загрузчик Модели проекта над читателем хранилища и рабочими каталогами:
// манифест в корне адреса проекта → файлы области model/ со сверкой сумм →
// рабочий каталог .tmp/model-work/project-model-<идентификатор>/ → читатель
// корня из каталога → сборка дерева. В S3 — только чтение. Отказы —
// исключения с причиной; при отказе рабочий каталог убран. Уборка каталога
// после успешной загрузки — обязанность вызвавшего: в нём вносятся правки
// для commit.

import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildProjectModel, createModelReader } from '../../index.ts';
import type { ModelReader } from '../../index.ts';
import { ChangeId, ModelAddress, ProjectName } from '../domain/versioning.ts';
import type {
  ChangeIdGenerator,
  ProjectModelLoader,
  ProjectModelLoaded,
  VersioningReader,
  WorkingCopies,
} from '../application/contracts.ts';
import { S3Client } from './s3-client.ts';
import { S3VersioningReader } from './s3-storage.ts';
import { readS3Environment } from './s3-environment.ts';
import { DirectoryWorkingCopies } from './working-copies.ts';
import { UuidChangeIdGenerator } from './change-id.ts';

export interface ProjectModelLoaderDeps {
  readonly reader: VersioningReader;
  readonly workingCopies: WorkingCopies;
  readonly changeIds: ChangeIdGenerator;
  /** Фабрика читателя Модели данных каталога — публичный вход корня. */
  readonly createModelReader: (projectDir: string) => ModelReader;
  /** Корень forge: рабочий каталог создаётся в его .tmp/model-work/. */
  readonly forgeRoot: string;
}

export class S3ProjectModelLoader implements ProjectModelLoader {
  private readonly deps: ProjectModelLoaderDeps;

  constructor(deps: ProjectModelLoaderDeps) {
    this.deps = deps;
  }

  async load(input: { readonly project: string }): Promise<ProjectModelLoaded> {
    // Имя проекта проверяется своим правилом до обращения к S3.
    const project = ProjectName.from(input.project).value;
    const address = ModelAddress.from(project);

    const current = await this.deps.reader.readManifest(project);
    if (current === null) {
      throw new Error(`проект ${project} не опубликован: манифеста в корне адреса ${address.root}/ нет`);
    }
    const moduleFiles = await this.deps.reader.readAreaFiles(project, 'model');
    if (moduleFiles === null) {
      throw new Error(`проект ${project} не опубликован: манифеста в корне адреса ${address.root}/ нет`);
    }

    const changeId = ChangeId.from(`project-model-${this.deps.changeIds.next()}`);
    const workDir = `.tmp/model-work/${changeId.value}`;
    await mkdir(resolve(this.deps.forgeRoot, workDir), { recursive: true });

    try {
      // Файлы области model/ ложатся в корень каталога — как у открытия
      // Изменения модели: путь области становится путём модуля.
      await this.deps.workingCopies.writeFiles(
        workDir,
        moduleFiles.map((file) => ({ path: file.path.slice('model/'.length), bytes: file.bytes })),
      );
      const read = await this.deps.createModelReader(resolve(this.deps.forgeRoot, workDir)).read();
      if (read.kind === 'empty') {
        throw new Error('модуль модели пуст — нет файлов proto/');
      }
      const { projectModel, violations } = buildProjectModel(project, current.manifestSha256, read.source);
      if (projectModel === null || violations.length > 0) {
        const list = violations.map((violation) => `${violation.file}:${violation.line}: ${violation.message}`).join('\n');
        throw new Error(`модуль модели не проходит правила формата:\n${list}`);
      }
      return { projectModel, workDir };
    } catch (error) {
      await this.deps.workingCopies.remove(workDir);
      throw error;
    }
  }
}

/** Фабрика загрузчика Модели проекта из переменных окружения команды
 *  операции: координаты и ключи S3 — те же, что у команды «Версионирование»
 *  [ENV-005]; без ключей отказывает до обращения к S3, назвав переменную.
 *  Значений доступа ответ и причины отказа не несут. */
export function createProjectModelLoader(env: NodeJS.ProcessEnv): ProjectModelLoader {
  const s3Environment = readS3Environment(env);
  const s3 = new S3Client({
    endpoint: s3Environment.endpoint,
    bucket: s3Environment.bucket,
    region: s3Environment.region,
    accessKey: s3Environment.accessKey,
    secretKey: s3Environment.secretKey,
  });
  const forgeRoot = resolve(import.meta.dirname, '../../../..');
  return new S3ProjectModelLoader({
    reader: new S3VersioningReader(s3),
    workingCopies: new DirectoryWorkingCopies({ forgeRoot }),
    changeIds: new UuidChangeIdGenerator(),
    createModelReader,
    forgeRoot,
  });
}
