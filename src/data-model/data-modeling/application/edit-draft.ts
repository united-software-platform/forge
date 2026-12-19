// Скелет правки черновика и шесть сценариев — по одному на команду, каждый
// с единственной публичной операцией execute [CLAR-008]. Порядок шагов решает
// Приложение [CLAR-013]: Сверка 1 до правки, план, запись, Сверка 1 после,
// возврат файла при провале. Скелет — не сценарий, публичной операции не имеет (D1).

import type { DomainModel } from '../../index.ts';
import type { ModelSource } from '../../index.ts';
import type { Violation } from '../../index.ts';
import type { ModelDraftWriter } from '../domain/draft-writer.ts';
import type {
  AddAttributePlan,
  AddEntityPlan,
  AddEnumPlan,
  AddEnumValuePlan,
  EditPlan,
  PlanResult,
} from '../domain/plan.ts';
import {
  planAddAttribute,
  planAddEntity,
  planAddEnum,
  planAddEnumValue,
} from '../domain/plan.ts';
import { ModuleNamespace } from '../domain/names.ts';
import type {
  AddAttributeInput,
  AddEntityInput,
  AddEnumInput,
  AddEnumValueInput,
  CheckModelInput,
  CommandOutput,
  DraftCheckResult,
  DraftValidator,
  ProjectState,
  ProjectStateReader,
  Refusal,
} from './contracts.ts';

const EMPTY_MODEL: DomainModel = { entities: [], enums: [] };
const EMPTY_SOURCE: ModelSource = { files: [] };

/** Сообщение о пустом модуле — то же, что печатала прежняя задача model-check. */
export const EMPTY_MODULE_MESSAGE = 'Модуль proto/ пуст — proto-файлов нет, проверять нечего.';

interface EditDraftPorts {
  readonly validator: DraftValidator;
  readonly writer: ModelDraftWriter;
}

function refusedOfViolations(violations: readonly Violation[]): CommandOutput {
  return {
    status: 'refused',
    refusals: violations.map((violation) => ({
      file: violation.file,
      line: violation.line,
      message: violation.message,
    })),
  };
}

function refusedOfReasons(reasons: readonly string[]): CommandOutput {
  return { status: 'refused', refusals: reasons.map((message) => ({ message })) };
}

function emptyOrValid(result: DraftCheckResult): { model: DomainModel; source: ModelSource } {
  if (result.kind === 'valid') return { model: result.model, source: result.source };
  return { model: EMPTY_MODEL, source: EMPTY_SOURCE };
}

/** Скелет правки: Сверка 1 до, план, запись, Сверка 1 после, возврат при провале. */
async function editDraft<TInput, TPlan extends EditPlan>(
  ports: EditDraftPorts,
  input: TInput,
  makePlan: (model: DomainModel, source: ModelSource, input: TInput) => PlanResult<TPlan>,
  describe: (plan: TPlan) => readonly string[],
): Promise<CommandOutput> {
  const before = await ports.validator.check();
  if (before.kind === 'invalid') return refusedOfViolations(before.violations);

  const { model, source } = emptyOrValid(before);
  const result = makePlan(model, source, input);
  if ('violations' in result) return refusedOfReasons(result.violations);

  const previous = await ports.writer.apply(result.plan);

  const after = await ports.validator.check();
  if (after.kind === 'invalid') {
    await ports.writer.restore(previous);
    return refusedOfViolations(after.violations);
  }
  if (after.kind === 'empty') {
    throw new Error(`после правки ${result.plan.file} модуль пуст — запись не выполнена`);
  }

  return { status: 'ok', messages: [...describe(result.plan)] };
}

function describeAddEntity(plan: AddEntityPlan): readonly string[] {
  const created = plan.createFile ? `создан ${plan.file} с пакетом ${plan.packageName}; ` : '';
  return [`${created}записан ${plan.file}: сообщения ${plan.entityName}Id и ${plan.entityName}`];
}

function describeAddAttribute(plan: AddAttributePlan): readonly string[] {
  return [
    `записан ${plan.file}: ${plan.entityName}.${plan.attributeName} — номер ${plan.number}${plan.optional ? ', optional' : ''}`,
  ];
}

function describeAddEnum(plan: AddEnumPlan): readonly string[] {
  const created = plan.createFile ? `создан ${plan.file} с пакетом ${plan.packageName}; ` : '';
  return [`${created}записан ${plan.file}: перечисление ${plan.enumName} — значений ${plan.values.length - 1}`];
}

function describeAddEnumValue(plan: AddEnumValuePlan): readonly string[] {
  return [`записан ${plan.file}: ${plan.enumName}.${plan.valueName} — номер ${plan.number}`];
}

/** Идентичность модуля: запись рабочего каталога есть — пространство имён;
 *  записи нет или имя вне правила — отказ с подсказкой об open. */
type ModuleIdentity =
  | { readonly namespace: ModuleNamespace }
  | { readonly refused: ReturnType<typeof refusedOfReasons> };

function moduleIdentityOf(state: ProjectState): ModuleIdentity {
  if (state.identity === undefined) {
    return {
      refused: refusedOfReasons([
        'нет записи рабочего каталога .forge-work.json — выполните команду open операции «Версионирование» и повторите',
      ]),
    };
  }
  try {
    return { namespace: ModuleNamespace.from(state.identity.project, state.identity.model) };
  } catch (error) {
    return { refused: refusedOfReasons([error instanceof Error ? error.message : String(error)]) };
  }
}

export class InitModelUseCase {
  private readonly stateReader: ProjectStateReader;
  private readonly ports: EditDraftPorts;

  constructor(deps: {
    readonly stateReader: ProjectStateReader;
    readonly validator: DraftValidator;
    readonly writer: ModelDraftWriter;
  }) {
    this.stateReader = deps.stateReader;
    this.ports = { validator: deps.validator, writer: deps.writer };
  }

  async execute(): Promise<CommandOutput> {
    const state = await this.stateReader.read();
    const identity = moduleIdentityOf(state);
    if ('refused' in identity) {
      return identity.refused;
    }

    if (state.hasBufYaml || state.hasProtoDir) {
      return refusedOfReasons(['модуль уже есть: найден buf.yaml или каталог proto/ — init работает только в проекте без модуля']);
    }

    const created = await this.ports.writer.createModule({
      packageName: identity.namespace.packageName,
      modelFilePath: identity.namespace.modelFilePath,
    });

    const after = await this.ports.validator.check();
    if (after.kind === 'invalid') {
      await this.ports.writer.removeCreated(created);
      return refusedOfViolations(after.violations);
    }

    return { status: 'ok', messages: created.map((path) => `создан ${path}`) };
  }
}

export class AddEntityUseCase {
  private readonly ports: EditDraftPorts;
  private readonly stateReader: ProjectStateReader;

  constructor(deps: EditDraftPorts & { readonly stateReader: ProjectStateReader }) {
    this.ports = { validator: deps.validator, writer: deps.writer };
    this.stateReader = deps.stateReader;
  }

  async execute(input: AddEntityInput): Promise<CommandOutput> {
    const identity = moduleIdentityOf(await this.stateReader.read());
    if ('refused' in identity) {
      return identity.refused;
    }
    return editDraft(
      this.ports,
      input,
      (model, source, i) => planAddEntity(model, source, i.entityName, identity.namespace),
      describeAddEntity,
    );
  }
}

export class AddAttributeUseCase {
  private readonly ports: EditDraftPorts;

  constructor(deps: EditDraftPorts) {
    this.ports = deps;
  }

  async execute(input: AddAttributeInput): Promise<CommandOutput> {
    return editDraft(
      this.ports,
      input,
      (model, source, i) =>
        planAddAttribute(model, source, i.entityName, i.attributeName, i.typeDesignation, i.optional),
      describeAddAttribute,
    );
  }
}

export class AddEnumUseCase {
  private readonly ports: EditDraftPorts;
  private readonly stateReader: ProjectStateReader;

  constructor(deps: EditDraftPorts & { readonly stateReader: ProjectStateReader }) {
    this.ports = { validator: deps.validator, writer: deps.writer };
    this.stateReader = deps.stateReader;
  }

  async execute(input: AddEnumInput): Promise<CommandOutput> {
    const identity = moduleIdentityOf(await this.stateReader.read());
    if ('refused' in identity) {
      return identity.refused;
    }
    return editDraft(
      this.ports,
      input,
      (model, source, i) => planAddEnum(model, source, i.enumName, i.values, identity.namespace),
      describeAddEnum,
    );
  }
}

export class AddEnumValueUseCase {
  private readonly ports: EditDraftPorts;

  constructor(deps: EditDraftPorts) {
    this.ports = deps;
  }

  async execute(input: AddEnumValueInput): Promise<CommandOutput> {
    return editDraft(
      this.ports,
      input,
      (model, source, i) => planAddEnumValue(model, source, i.enumName, i.valueName),
      describeAddEnumValue,
    );
  }
}

export class CheckModelUseCase {
  private readonly validator: DraftValidator;

  constructor(deps: { readonly validator: DraftValidator }) {
    this.validator = deps.validator;
  }

  async execute(_input: CheckModelInput): Promise<CommandOutput> {
    const result = await this.validator.check();
    if (result.kind === 'empty') {
      return { status: 'ok', messages: [EMPTY_MODULE_MESSAGE] };
    }
    if (result.kind === 'invalid') {
      return refusedOfViolations(result.violations);
    }
    return { status: 'ok', messages: ['Нарушений нет.'] };
  }
}
