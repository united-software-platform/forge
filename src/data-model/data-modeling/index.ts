// Публичный вход контекста «Моделирование данных»: сценарии команд
// формирования черновика и их контракты. Импорт внутренних файлов контекста
// из другого контекста запрещён — только отсюда.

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
  InitModelInput,
  AddEntityInput,
  AddAttributeInput,
  AddEnumInput,
  AddEnumValueInput,
  CheckModelInput,
} from './application/contracts.ts';
