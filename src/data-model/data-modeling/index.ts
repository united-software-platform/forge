// Публичный вход контекста «Моделирование данных»: сценарии команд
// формирования черновика, их контракты и commit Модели проекта. Импорт
// внутренних файлов контекста из другого контекста запрещён — только отсюда.

export {
  InitModelUseCase,
  AddEntityUseCase,
  AddAttributeUseCase,
  AddEnumUseCase,
  AddEnumValueUseCase,
  CheckModelUseCase,
} from './application/edit-draft.ts';
export type {
  CommandOutput,
  Refusal,
  AddEntityInput,
  AddAttributeInput,
  AddEnumInput,
  AddEnumValueInput,
  CheckModelInput,
} from './application/contracts.ts';
export { CommitProjectModelUseCase } from './application/commit-project-model.ts';
export type {
  CommitProjectModelInput,
  CommitProjectModelOutput,
  CommitProjectModelCommitted,
  CommittedFile,
} from './application/commit-project-model.ts';
export { commitProjectModel } from './infrastructure/commit-project-model.ts';
