// Задача 3.2: сценарии на подменных портах — отказ по аргументам не вызывает
// запись; не прошедшая пост-проверка возвращает файл к прежнему виду; check
// возвращает перечень нарушений; init при существующем модуле — нарушение.
// buf и службы не нужны (D12).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AddAttributeUseCase,
  AddEntityUseCase,
  CheckModelUseCase,
  EMPTY_MODULE_MESSAGE,
  InitModelUseCase,
} from '../../../src/data-model/data-modeling/application/edit-draft.ts';
import type {
  DraftCheckResult,
  DraftValidator,
  ProjectState,
  ProjectStateReader,
} from '../../../src/data-model/data-modeling/application/contracts.ts';
import type { ModelDraftWriter, PreviousFileContent } from '../../../src/data-model/data-modeling/domain/draft-writer.ts';
import type { EditPlan } from '../../../src/data-model/data-modeling/domain/plan.ts';
import type { DomainModel } from '../../../src/data-model/index.ts';
import type { ModelSource } from '../../../src/data-model/index.ts';

const MODEL: DomainModel = { entities: [], enums: [] };
const SOURCE: ModelSource = {
  files: [{ name: 'pkg/model.proto', package: 'pkg', messages: [], enums: [] }],
};

function validResult(): DraftCheckResult {
  return { kind: 'valid', model: MODEL, source: SOURCE };
}

/** Валидатор со сценарием ответов по вызовам: до правки, после правки, … */
function scriptedValidator(results: readonly DraftCheckResult[]): DraftValidator & { readonly calls: () => number } {
  let calls = 0;
  const validator: DraftValidator = {
    check: async () => {
      const result = results[Math.min(calls, results.length - 1)];
      calls += 1;
      return result;
    },
  };
  return Object.assign(validator, { calls: () => calls });
}

/** Писатель, записывающий историю вызовов вместо файлов. */
function recordingWriter(): ModelDraftWriter & {
  readonly applied: readonly EditPlan[];
  readonly restored: readonly (readonly PreviousFileContent[])[];
  readonly createdModules: readonly string[];
  readonly removed: readonly (readonly string[])[];
} {
  const applied: EditPlan[] = [];
  const restored: PreviousFileContent[][] = [];
  const createdModules: string[] = [];
  const removed: string[][] = [];
  const writer: ModelDraftWriter = {
    apply: async (plan) => {
      applied.push(plan);
      return [{ path: plan.file, content: 'прежнее содержание' }];
    },
    restore: async (files) => {
      restored.push([...files]);
    },
    createModule: async () => {
      createdModules.push('pkg');
      return ['buf.yaml', 'forge.yaml', 'proto/pkg/model.proto'];
    },
    removeCreated: async (paths) => {
      removed.push([...paths]);
    },
  };
  return Object.assign(writer, { applied, restored, createdModules, removed });
}

function emptyState(): ProjectStateReader {
  return { read: async (): Promise<ProjectState> => ({ hasBufYaml: false, hasProtoDir: false, hasForgeYaml: false }) };
}

test('отказ по аргументам не вызывает запись', async () => {
  // Сценарий «Отказ по аргументам»: Сущности нет — отказ, файлов не меняли.
  const validator = scriptedValidator([validResult()]);
  const writer = recordingWriter();
  const useCase = new AddAttributeUseCase({ validator, writer });

  const output = await useCase.execute({
    entityName: 'Customer', attributeName: 'note', typeDesignation: 'string', optional: false,
  });

  assert.equal(output.status, 'refused');
  assert.deepEqual(writer.applied, []);
  assert.equal(validator.calls(), 1);
});

test('отказ по черновику возвращает перечень нарушений без записи', async () => {
  // Сценарий «Отказ по черновику»: Сверка 1 до правки не прошла.
  const validator = scriptedValidator([
    { kind: 'invalid', violations: [{ file: 'model.proto', line: 7, message: 'Сущность Order без идентификатора' }] },
  ]);
  const writer = recordingWriter();
  const useCase = new AddEntityUseCase({ validator, writer });

  const output = await useCase.execute({ entityName: 'Customer' });

  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.deepEqual(output.refusals, [{ file: 'model.proto', line: 7, message: 'Сущность Order без идентификатора' }]);
  }
  assert.deepEqual(writer.applied, []);
});

test('не прошедшая пост-проверка вызывает возврат файла', async () => {
  // Сценарий «Нарушение найдено после правки»: файл возвращён к прежнему виду.
  const validator = scriptedValidator([
    validResult(),
    { kind: 'invalid', violations: [{ file: 'model.proto', line: 9, message: 'Атрибут count: тип uint32 вне словаря типов' }] },
  ]);
  const writer = recordingWriter();
  const useCase = new AddEntityUseCase({ validator, writer });

  const output = await useCase.execute({ entityName: 'Customer' });

  assert.equal(output.status, 'refused');
  assert.equal(writer.applied.length, 1);
  assert.equal(writer.restored.length, 1);
  assert.deepEqual(writer.restored[0], [{ path: 'proto/pkg/model.proto', content: 'прежнее содержание' }]);
  if (output.status === 'refused') {
    assert.match(output.refusals[0].message, /вне словаря/);
  }
});

test('успешная правка записывает файл и называет его в сообщении', async () => {
  // Сценарий «Выполнено»: код 0, stdout называет записанный файл.
  const validator = scriptedValidator([validResult(), validResult()]);
  const writer = recordingWriter();
  const useCase = new AddEntityUseCase({ validator, writer });

  const output = await useCase.execute({ entityName: 'Customer' });

  assert.equal(output.status, 'ok');
  if (output.status === 'ok') {
    assert.ok(output.messages.some((message) => message.includes('proto/pkg/model.proto')));
  }
  assert.equal(writer.restored.length, 0);
});

test('check: нарушений нет, нарушения перечислены, пустой модуль — сообщение', async () => {
  const clean = new CheckModelUseCase({ validator: scriptedValidator([validResult()]) });
  assert.deepEqual(await clean.execute({}), { status: 'ok', messages: ['Нарушений нет.'] });

  const broken = scriptedValidator([
    { kind: 'invalid', violations: [{ file: 'model.proto', line: 3, message: 'нарушение' }] },
  ]);
  const refusing = new CheckModelUseCase({ validator: broken });
  const output = await refusing.execute({});
  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.deepEqual(output.refusals, [{ file: 'model.proto', line: 3, message: 'нарушение' }]);
  }

  const empty = new CheckModelUseCase({ validator: scriptedValidator([{ kind: 'empty' }]) });
  assert.deepEqual(await empty.execute({}), { status: 'ok', messages: [EMPTY_MODULE_MESSAGE] });
});

test('init при существующем модуле возвращает нарушение', async () => {
  const validator = scriptedValidator([validResult()]);
  const writer = recordingWriter();
  const useCase = new InitModelUseCase({
    stateReader: { read: async () => ({ hasBufYaml: true, hasProtoDir: false, hasForgeYaml: false }) },
    validator,
    writer,
  });

  const output = await useCase.execute({ packageName: 'shop.orders' });

  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.match(output.refusals[0].message, /модуль уже есть/);
  }
  assert.deepEqual(writer.createdModules, []);
});

test('init с именем пакета вне правил отказывает до записи', async () => {
  const validator = scriptedValidator([validResult()]);
  const writer = recordingWriter();
  const useCase = new InitModelUseCase({ stateReader: emptyState(), validator, writer });

  const output = await useCase.execute({ packageName: 'shop-orders' });

  assert.equal(output.status, 'refused');
  assert.deepEqual(writer.createdModules, []);
});

test('init создаёт модуль и проходит Сверку 1', async () => {
  const validator = scriptedValidator([validResult(), validResult()]);
  const writer = recordingWriter();
  const useCase = new InitModelUseCase({ stateReader: emptyState(), validator, writer });

  const output = await useCase.execute({ packageName: 'shop.orders' });

  assert.equal(output.status, 'ok');
  assert.deepEqual(writer.createdModules, ['pkg']);
  assert.deepEqual(writer.removed, []);
});

test('init при непрошедшей пост-проверке удаляет созданное', async () => {
  // init вызывает Сверку 1 один раз — после создания модуля.
  const validator = scriptedValidator([
    { kind: 'invalid', violations: [{ file: 'proto/pkg/model.proto', line: 3, message: 'ошибка' }] },
  ]);
  const writer = recordingWriter();
  const useCase = new InitModelUseCase({ stateReader: emptyState(), validator, writer });

  const output = await useCase.execute({ packageName: 'shop.orders' });

  assert.equal(output.status, 'refused');
  assert.deepEqual(writer.removed, [['buf.yaml', 'forge.yaml', 'proto/pkg/model.proto']]);
});
