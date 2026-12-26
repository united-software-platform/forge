// Фабрика commit Модели проекта: собирает сценарий над писателем, Сверкой 1
// и читателем состояния проекта каталога — один вход для вызвавшего.

import type { ProjectModel } from '../../index.ts';
import { CommitProjectModelUseCase } from '../application/commit-project-model.ts';
import type { CommitProjectModelOutput } from '../application/commit-project-model.ts';
import { DraftValidatorAdapter } from './draft-validator.ts';
import { FileModelDraftWriter } from './file-draft-writer.ts';
import { FsProjectStateReader } from './project-state-reader.ts';

/** Commit Модели проекта: фиксирует правки дерева в файлах моделей
 *  рабочего каталога — проверяет дерево и модуль, пишет планами, сверяет
 *  модуль после записи; отказ возвращает файлы к прежнему виду. */
export function commitProjectModel(input: {
  readonly projectModel: ProjectModel;
  readonly projectDir: string;
}): Promise<CommitProjectModelOutput> {
  const useCase = new CommitProjectModelUseCase({
    validator: new DraftValidatorAdapter(input.projectDir),
    writer: new FileModelDraftWriter(input.projectDir),
    stateReader: new FsProjectStateReader(input.projectDir),
  });
  return useCase.execute({ projectModel: input.projectModel });
}
