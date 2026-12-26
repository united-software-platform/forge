// Модель проекта — полное дерево структуры проекта-потребителя: проект,
// модели проекта с их Сущностями, Атрибутами и перечислениями. Единый
// интерфейс узла — вид, имя, путь от корня, родитель и дети — поиск и обход
// работают с любым узлом одинаково. Бизнес-действия ADR-011 — Создание
// модели, Редактирование, Удаление — методы корня: add, remove, change.
// Действие строит дерево-кандидат и проверяет его правилами формата тем же
// кодом, что Сверка 1, и правилами имён; недопустимое отказывает перечнем
// нарушений с путём узла, дерево прежнее. Правки запоминаются сравнением
// с загруженным деревом: состояния узлов и перечень изменений. Действия
// только в памяти — файлы и S3 не трогаются. Дерево — рабочее представление
// на время вызова: единственное хранимое описание — proto, дерево собирается
// заново из модуля.

import type { AttributeType, DomainAttribute } from './model.ts';
import type { ModelSource } from './source.ts';
import type { Violation } from './violation.ts';
import { compareViolations } from './violation.ts';
import { buildModel, isIdentifierMessage } from './rules.ts';
import { ModuleNamespace } from './names.ts';
import { isPascalCase, isReservedTypeName, isSnakeCase, isUpperSnakeCase } from './names.ts';
import { parseCommonTypeDesignation } from './type-designation.ts';

/** Вид узла дерева Модели проекта. */
export type ProjectNodeKind =
  | 'project'
  | 'model'
  | 'entity'
  | 'attribute'
  | 'enum'
  | 'enum-value';

/** Состояние узла относительно загруженного состояния проекта. */
export type ProjectNodeState = 'unchanged' | 'added' | 'removed' | 'changed';

/** Общая часть узла: вид, имя, путь от корня, родитель, дети, состояние.
 *  Публичный тип узла — объединение ProjectNode; база не экспортируется. */
interface ProjectNodeBase {
  readonly kind: ProjectNodeKind;
  readonly name: string;
  /** Путь от корня: сегменты через «/», начинается именем проекта. */
  readonly path: string;
  readonly parent: ProjectNode | null;
  readonly children: readonly ProjectNode[];
  /** Состояние относительно загруженного состояния проекта. */
  readonly state: ProjectNodeState;
}

/** Корень дерева — проект: имя проекта, модели проекта и сумма манифеста
 *  Версии модели, по которой дерево собрано. Поиск по пути и обход —
 *  от корня, одинаково для узлов любого вида. Действия возвращают новое
 *  дерево; загруженное остаётся нетронутым — с ним сравниваются правки. */
export interface ProjectModel extends ProjectNodeBase {
  readonly kind: 'project';
  readonly name: string;
  readonly parent: null;
  /** Дети корня — модели проекта. */
  readonly children: readonly ModelNode[];
  /** Сумма манифеста Версии модели, по которой собрано дерево. */
  readonly manifestSha256: string;
  /** Модели проекта. */
  readonly models: readonly ModelNode[];
  /** Загруженное состояние проекта — база сравнения правок. */
  readonly loaded: ProjectModel;
  /** Корни удалённых поддеревьев с прежним составом. */
  readonly removedNodes: readonly ProjectNode[];
  /** Узел по пути от корня; несуществующий путь — null. */
  find(path: string): ProjectNode | null;
  /** Обход дерева от корня вглубь: родитель раньше детей, каждый узел
   *  один раз. Удалённые узлы не обходятся — они в removedNodes. */
  walk(): readonly ProjectNode[];
  /** Добавить ребёнка узлу — Создание модели и Редактирование. */
  add(parentPath: string, input: ProjectModelActionInput): ProjectModelActionResult;
  /** Удалить узел по пути — Удаление. */
  remove(path: string): ProjectModelActionResult;
  /** Изменить Атрибут по пути — тип и обязательность, номер прежний. */
  change(path: string, input: AttributeChangeInput): ProjectModelActionResult;
  /** Перечень изменений относительно загруженного состояния. */
  changes(): readonly ProjectModelChange[];
  /** Дерево, считающее текущее состояние загруженным: состояния узлов
   *  сбрасываются, перечень изменений пуст. Вызывается после commit. */
  asLoaded(): ProjectModel;
}

/** Модель проекта — пакет модуля `<проект>.<модель>.v1`: имя — сегмент
 *  пакета, подчёркивания заменены дефисами, как у имени модели открытия
 *  Изменения модели. Дети — Сущности и перечисления. */
export interface ModelNode extends ProjectNodeBase {
  readonly kind: 'model';
  readonly parent: ProjectModel;
  /** Пакет модуля: shop.order_item.v1. */
  readonly packageName: string;
  /** Файлы пакета — путями относительно модуля. */
  readonly files: readonly string[];
}

/** Сущность модели проекта. Дети — Атрибуты; `id` — первым. */
export interface EntityNode extends ProjectNodeBase {
  readonly kind: 'entity';
  readonly parent: ModelNode;
  readonly children: readonly AttributeNode[];
  /** Файл объявления — относительно модуля. */
  readonly file: string;
}

/** Атрибут Сущности: тип словаря, обязательность и номер поля — из модуля. */
export interface AttributeNode extends ProjectNodeBase {
  readonly kind: 'attribute';
  readonly parent: EntityNode;
  readonly children: readonly [];
  readonly type: AttributeType;
  readonly optional: boolean;
  /** Номер поля в сообщении. */
  readonly number: number;
  /** Прежнее значение — у изменённого Атрибута. */
  readonly previous?: { readonly type: AttributeType; readonly optional: boolean };
}

/** Перечисление модели проекта. Дети — значения без нулевого. */
export interface EnumNode extends ProjectNodeBase {
  readonly kind: 'enum';
  readonly parent: ModelNode;
  readonly children: readonly EnumValueNode[];
  /** Файл объявления — относительно модуля. */
  readonly file: string;
}

/** Значение перечисления — без нулевого (..._UNSPECIFIED), с номером
 *  из модуля. */
export interface EnumValueNode extends ProjectNodeBase {
  readonly kind: 'enum-value';
  readonly parent: EnumNode;
  readonly children: readonly [];
  readonly number: number;
}

/** Узел дерева Модели проекта — объединение видов; сужается по kind. */
export type ProjectNode =
  | ProjectModel
  | ModelNode
  | EntityNode
  | AttributeNode
  | EnumNode
  | EnumValueNode;

/** Ввод действия «добавить ребёнка»: вид и данные узла. */
export type ProjectModelActionInput =
  | { readonly kind: 'model'; readonly name: string }
  | { readonly kind: 'entity'; readonly name: string }
  | { readonly kind: 'attribute'; readonly name: string; readonly type: string; readonly optional?: boolean }
  | { readonly kind: 'enum'; readonly name: string; readonly values: readonly string[] }
  | { readonly kind: 'enum-value'; readonly name: string };

/** Изменение Атрибута: тип и обязательность; номер сохраняется. */
export interface AttributeChangeInput {
  readonly type?: string;
  readonly optional?: boolean;
}

/** Нарушение действия — с путём узла, к которому относится. */
export interface ProjectModelActionViolation {
  readonly path: string;
  readonly message: string;
}

/** Результат действия: новое дерево или перечень нарушений — дерево
 *  при отказе прежнее. */
export type ProjectModelActionResult =
  | { readonly ok: true; readonly projectModel: ProjectModel }
  | { readonly ok: false; readonly violations: readonly ProjectModelActionViolation[] };

/** Запись перечня изменений — действие над одним узлом: самодостаточна,
 *  по ней строится миграция без обращения к прежней и новой Моделям
 *  данных. */
export interface ProjectModelChange {
  /** Модель записи — имя модели. */
  readonly model: string;
  /** Область: перемена самой модели или состава модели. */
  readonly scope: 'модель' | 'состав модели';
  /** Тип элемента. */
  readonly elementType: 'модель' | 'сущность' | 'поле' | 'перечисление' | 'значение';
  readonly path: string;
  readonly name: string;
  readonly action: 'добавлено' | 'удалено' | 'изменено';
  /** Узел: новый — у добавленного и изменённого, прежний с прежним
   *  составом — у удалённого. */
  readonly node: ProjectNode;
  /** Прежнее значение — у изменённого Атрибута. */
  readonly previous?: { readonly type: AttributeType; readonly optional: boolean };
}

/** Обход вглубь от узла: узел раньше детей, братья — в порядке детей. */
export function walkProjectNode(node: ProjectNode, into: ProjectNode[] = []): readonly ProjectNode[] {
  into.push(node);
  for (const child of node.children) {
    walkProjectNode(child, into);
  }
  return into;
}

/** Ребёнок узла по имени; нет — null. */
function pickChild(parent: ProjectNode, name: string): ProjectNode | null {
  for (const child of parent.children) {
    if (child.name === name) {
      return child;
    }
  }
  return null;
}

/** Поиск по пути от корня: первый сегмент — имя самого корня, дальнейшие
 *  сегменты выбирают детей по имени. Несуществующий путь — null. */
export function findProjectNode(root: ProjectModel, path: string): ProjectNode | null {
  const segments = path.split('/');
  if (segments[0] !== root.name) {
    return null;
  }
  let current: ProjectNode | null = root;
  for (const segment of segments.slice(1)) {
    if (current === null) {
      return null;
    }
    current = pickChild(current, segment);
  }
  return current;
}

/** Результат сборки: дерево или, при нарушениях, перечень — файл, строка,
 *  сообщение; дерево по модулю с нарушениями не строится. */
export interface BuildProjectModelResult {
  readonly projectModel: ProjectModel | null;
  readonly violations: readonly Violation[];
}

/** Строит Модель проекта из разобранного модуля. Правила формата проверяет
 *  тем же кодом, что Сверка 1 — buildModel; сверх того каждый файл обязан
 *  объявлять пакет пространства имён проекта вида `<проект>.<модель>.v1`.
 *  Модели — пакеты по имени; Сущности и перечисления — по имени; Атрибуты —
 *  в порядке модуля, `id` первым; нулевое значение перечисления узлом
 *  не становится. Модуль с нарушениями дерева не даёт. */
export function buildProjectModel(
  project: string,
  manifestSha256: string,
  source: ModelSource,
): BuildProjectModelResult {
  const violations = validateProjectSource(project, source);
  if (violations.length > 0) {
    return { projectModel: null, violations };
  }
  return {
    projectModel: assembleProjectModel({ project, manifestSha256, source, loaded: null, removed: [] }),
    violations: [],
  };
}

/** Проверяет источник правилами формата и пространствами имён проекта. */
function validateProjectSource(project: string, source: ModelSource): readonly Violation[] {
  const violations: Violation[] = [...namespaceViolations(project, source)];
  violations.push(...buildModel(source).violations);
  if (violations.length > 0) {
    violations.sort(compareViolations);
  }
  return violations;
}

/** Проверяет дерево Модели проекта правилами формата Модели данных — тем же
 *  кодом, что Сверка 1: дерево переводится в источник модуля и проходит
 *  buildModel и правила пространства имён. Пустой перечень — дерево
 *  допустимо. */
export function validateProjectModel(tree: ProjectModel): readonly Violation[] {
  return validateProjectSource(tree.name, { files: projectModelToDraft(tree) });
}

interface AssembleOptions {
  readonly project: string;
  readonly manifestSha256: string;
  readonly source: ModelSource;
  /** Загруженное дерево — база сравнения состояний; null — собирается само
   *  загруженное дерево. */
  readonly loaded: ProjectModel | null;
  /** Корни удалённых поддеревьев — переносятся в производное дерево. */
  readonly removed: readonly ProjectNode[];
}

/** Собирает дерево из проверенного источника; состояния узлов — сравнением
 *  с загруженным деревом по пути. */
function assembleProjectModel(options: AssembleOptions): ProjectModel {
  const { project, manifestSha256, source, loaded: loadedBase } = options;

  // Пакет файла → файлы пакета; файлы модуля отсортированы именем — как
  // читатель корня отдаёт источник.
  const packageFiles = new Map<string, string[]>();
  for (const file of source.files) {
    const files = packageFiles.get(file.package) ?? [];
    files.push(file.name);
    packageFiles.set(file.package, files);
  }

  // Типы словаря — из проверенной Доменной модели: fullName → атрибуты.
  const attributesByEntity = new Map<string, ReadonlyMap<string, DomainAttribute>>();
  for (const entity of buildModel(source).model.entities) {
    attributesByEntity.set(entity.fullName, new Map(entity.attributes.map((attribute) => [attribute.name, attribute])));
  }

  const stateByPath = (path: string): ProjectNodeState =>
    loadedBase === null || loadedBase.find(path) !== null ? 'unchanged' : 'added';

  const modelChildren: ModelNode[] = [];
  const root: ProjectModel = {
    kind: 'project',
    name: project,
    path: project,
    parent: null,
    children: modelChildren,
    state: 'unchanged',
    manifestSha256,
    models: modelChildren,
    get loaded(): ProjectModel {
      return loadedBase ?? root;
    },
    removedNodes: options.removed,
    find: (path: string): ProjectNode | null => findProjectNode(root, path),
    walk: (): readonly ProjectNode[] => walkProjectNode(root),
    add: (parentPath: string, input: ProjectModelActionInput): ProjectModelActionResult => addAction(root, parentPath, input),
    remove: (path: string): ProjectModelActionResult => removeAction(root, path),
    change: (path: string, input: AttributeChangeInput): ProjectModelActionResult => changeAction(root, path, input),
    changes: (): readonly ProjectModelChange[] => projectModelChanges(root),
    asLoaded: (): ProjectModel =>
      assembleProjectModel({
        project,
        manifestSha256,
        source: { files: projectModelToDraft(root) },
        loaded: null,
        removed: [],
      }),
  };

  for (const [packageName, files] of [...packageFiles].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const parsed = ModuleNamespace.parsePackage(packageName);
    const modelName = parsed?.model ?? packageName.split('.')[1] ?? packageName;

    const children: ProjectNode[] = [];
    const modelNode: ModelNode = {
      kind: 'model',
      name: modelName,
      path: `${project}/${modelName}`,
      parent: root,
      children,
      state: stateByPath(`${project}/${modelName}`),
      packageName,
      files: [...files].sort((a, b) => (a < b ? -1 : 1)),
    };
    modelChildren.push(modelNode);

    const declarations = source.files
      .filter((file) => file.package === packageName)
      .flatMap((file) => [
        ...file.messages
          .filter((message) => !isIdentifierMessage(message))
          .map((message) => ({ kind: 'entity' as const, name: message.name, file: file.name, message })),
        ...file.enums.map((en) => ({ kind: 'enum' as const, name: en.name, file: file.name, en })),
      ])
      .sort((a, b) => (a.name < b.name ? -1 : 1));

    for (const declaration of declarations) {
      if (declaration.kind === 'enum') {
        const enumPath = `${modelNode.path}/${declaration.name}`;
        const valueChildren: EnumValueNode[] = [];
        const enumNode: EnumNode = {
          kind: 'enum',
          name: declaration.name,
          path: enumPath,
          parent: modelNode,
          children: valueChildren,
          state: stateByPath(enumPath),
          file: declaration.file,
        };
        children.push(enumNode);
        // Нулевое значение (..._UNSPECIFIED) в дерево не входит.
        for (const value of declaration.en.values.filter((value) => value.number !== 0)) {
          valueChildren.push({
            kind: 'enum-value',
            name: value.name,
            path: `${enumPath}/${value.name}`,
            parent: enumNode,
            children: [],
            state: stateByPath(`${enumPath}/${value.name}`),
            number: value.number,
          });
        }
        continue;
      }

      const entityPath = `${modelNode.path}/${declaration.name}`;
      const attributeChildren: AttributeNode[] = [];
      const entityNode: EntityNode = {
        kind: 'entity',
        name: declaration.name,
        path: entityPath,
        parent: modelNode,
        children: attributeChildren,
        state: stateByPath(entityPath),
        file: declaration.file,
      };
      children.push(entityNode);

      // Атрибуты — в порядке модуля; тип словаря и обязательность — из
      // проверенной Доменной модели.
      const domainAttributes = attributesByEntity.get(declaration.message.fullName) ?? new Map();
      for (const field of declaration.message.fields) {
        const domainAttribute = domainAttributes.get(field.name);
        if (domainAttribute === undefined) {
          continue; // не бывает: модуль прошёл правила формата без нарушений
        }
        const attributePath = `${entityPath}/${field.name}`;
        let state = stateByPath(attributePath);
        let previous: { readonly type: AttributeType; readonly optional: boolean } | undefined;
        if (state === 'unchanged' && loadedBase !== null) {
          const before = loadedBase.find(attributePath);
          if (
            before !== null &&
            before.kind === 'attribute' &&
            (!sameAttributeType(before.type, domainAttribute.type) || before.optional !== domainAttribute.optional)
          ) {
            state = 'changed';
            previous = { type: before.type, optional: before.optional };
          }
        }
        attributeChildren.push({
          kind: 'attribute',
          name: field.name,
          path: attributePath,
          parent: entityNode,
          children: [],
          state,
          ...(previous === undefined ? {} : { previous }),
          type: domainAttribute.type,
          optional: domainAttribute.optional,
          number: field.number,
        });
      }
    }
  }

  return root;
}

/** Нарушения пространства имён: каждый файл модуля обязан объявлять пакет
 *  `<проект>.<модель>.v1` — первый сегмент совпадает с проектом, вид пакета
 *  разбирается ModuleNamespace. Иное — нарушение с именем файла. */
function namespaceViolations(project: string, source: ModelSource): readonly Violation[] {
  const projectSegment = project.replace(/-/g, '_');
  const violations: Violation[] = [];
  for (const file of source.files) {
    const packageName = file.package;
    const firstSegment = packageName.split('.')[0] ?? '';
    if (packageName === '' || firstSegment !== projectSegment) {
      violations.push({
        file: file.name,
        line: 0,
        message: `пакет файла вне пространства имён проекта ${project}: файл объявляет пакет «${packageName}», первый сегмент должен быть «${projectSegment}»`,
      });
      continue;
    }
    if (ModuleNamespace.parsePackage(packageName) === null) {
      violations.push({
        file: file.name,
        line: 0,
        message: `пакет файла не вида <проект>.<модель>.v1: «${packageName}»`,
      });
    }
  }
  return violations;
}

/** Равенство типов словаря. */
function sameAttributeType(a: AttributeType, b: AttributeType): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  if (a.kind === 'scalar' && b.kind === 'scalar') {
    return a.scalar === b.scalar;
  }
  if (a.kind === 'identifier' && b.kind === 'identifier') {
    return a.idMessageFullName === b.idMessageFullName;
  }
  if (a.kind === 'enum' && b.kind === 'enum') {
    return a.enumFullName === b.enumFullName;
  }
  return true; // timestamp | date
}

// -- Действия над деревом ---------------------------------------------------
//
// Действие переводит текущее дерево в черновик модуля, вносит правку,
// проверяет черновик правилами формата и собирает новое дерево. Загруженное
// дерево и текущее не меняются: узлы неизменяемы, действие возвращает новое
// дерево с той же базой сравнения.

/** Черновик файла модуля — мутабельная форма ModelSource для правок. */
interface DraftField {
  name: string;
  number: number;
  label: string;
  type: string;
  typeName?: string;
  proto3Optional?: boolean;
  inOneof: boolean;
  line: number;
}

interface DraftMessage {
  name: string;
  fullName: string;
  line: number;
  fields: DraftField[];
}

interface DraftEnum {
  name: string;
  fullName: string;
  line: number;
  values: { name: string; number: number }[];
}

interface DraftFile {
  name: string;
  package: string;
  messages: DraftMessage[];
  enums: DraftEnum[];
}

/** proto-вид типа словаря: имя TYPE_* и полное имя типа. */
function protoViewOf(type: AttributeType): { readonly type: string; readonly typeName?: string } {
  switch (type.kind) {
    case 'scalar':
      return { type: `TYPE_${type.scalar.toUpperCase()}` };
    case 'timestamp':
      return { type: 'TYPE_MESSAGE', typeName: '.google.protobuf.Timestamp' };
    case 'date':
      return { type: 'TYPE_MESSAGE', typeName: '.google.type.Date' };
    case 'identifier':
      return { type: 'TYPE_MESSAGE', typeName: `.${type.idMessageFullName}` };
    case 'enum':
      return { type: 'TYPE_ENUM', typeName: `.${type.enumFullName}` };
  }
}

/** Поле черновика из Атрибута: имя, номер и proto-вид типа. */
function attributeFieldDraft(name: string, number: number, type: AttributeType, optional: boolean): DraftField {
  const view = protoViewOf(type);
  return {
    name,
    number,
    label: 'LABEL_OPTIONAL',
    type: view.type,
    ...(view.typeName === undefined ? {} : { typeName: view.typeName }),
    proto3Optional: optional ? true : undefined,
    inOneof: optional,
    line: 0,
  };
}

/** Сообщение-идентификатор Сущности: <Имя>Id с единственным полем value. */
function identifierDraft(entityName: string, packageName: string): DraftMessage {
  return {
    name: `${entityName}Id`,
    fullName: `${packageName}.${entityName}Id`,
    line: 0,
    fields: [{ name: 'value', number: 1, label: 'LABEL_OPTIONAL', type: 'TYPE_STRING', inOneof: false, line: 0 }],
  };
}

/** Дерево → черновик модуля: сообщения-идентификаторы восстанавливаются
 *  по Сущностям, нулевые значения перечислений в дереве отсутствуют —
 *  черновик их тоже не носит. */
function projectModelToDraft(tree: ProjectModel): DraftFile[] {
  const draft: DraftFile[] = [];
  const fileByName = new Map<string, DraftFile>();
  for (const model of tree.models) {
    for (const name of model.files) {
      const file: DraftFile = { name, package: model.packageName, messages: [], enums: [] };
      draft.push(file);
      fileByName.set(name, file);
    }
  }
  for (const model of tree.models) {
    for (const child of model.children) {
      if (child.kind === 'entity') {
        const file = fileByName.get(child.file);
        if (file === undefined) {
          continue; // не бывает: файл узла перечислен в файлах модели
        }
        file.messages.push(identifierDraft(child.name, model.packageName));
        file.messages.push({
          name: child.name,
          fullName: `${model.packageName}.${child.name}`,
          line: 0,
          fields: child.children.map((attribute) =>
            attributeFieldDraft(attribute.name, attribute.number, attribute.type, attribute.optional),
          ),
        });
      } else if (child.kind === 'enum') {
        const file = fileByName.get(child.file);
        if (file === undefined) {
          continue;
        }
        file.enums.push({
          name: child.name,
          fullName: `${model.packageName}.${child.name}`,
          line: 0,
          values: child.children.map((value) => ({ name: value.name, number: value.number })),
        });
      }
    }
  }
  draft.sort((a, b) => (a.name < b.name ? -1 : 1));
  return draft;
}

function draftFileByName(draft: readonly DraftFile[], name: string): DraftFile {
  const file = draft.find((candidate) => candidate.name === name);
  if (file === undefined) {
    throw new Error(`внутренняя ошибка действия: файла нет в черновике модуля — ${name}`);
  }
  return file;
}

function draftMessageByName(file: DraftFile, name: string): DraftMessage {
  const message = file.messages.find((candidate) => candidate.name === name);
  if (message === undefined) {
    throw new Error(`внутренняя ошибка действия: сообщения нет в черновике модуля — ${name}`);
  }
  return message;
}

function draftEnumByName(file: DraftFile, name: string): DraftEnum {
  const en = file.enums.find((candidate) => candidate.name === name);
  if (en === undefined) {
    throw new Error(`внутренняя ошибка действия: перечисления нет в черновике модуля — ${name}`);
  }
  return en;
}

/** Файл модели каталога пакета: существующий в файлах модели либо новый
 *  с пакетом модели — куда формирование пишет новые объявления. */
function ensureModelDraftFile(draft: DraftFile[], project: string, model: ModelNode): DraftFile {
  const filePath = ModuleNamespace.from(project, model.name).modelFilePath;
  let file = draft.find((candidate) => candidate.name === filePath);
  if (file === undefined) {
    file = { name: filePath, package: model.packageName, messages: [], enums: [] };
    draft.push(file);
  }
  return file;
}

function refused(path: string, message: string): ProjectModelActionResult {
  return { ok: false, violations: [{ path, message }] };
}

/** Проверяет черновик и собирает производное дерево с базой сравнения
 *  и удалёнными узлами текущего; нарушения — отказ с путём узла действия. */
function deriveTree(
  base: ProjectModel,
  draft: readonly DraftFile[],
  violations: readonly ProjectModelActionViolation[],
  targetPath: string,
  extraRemoved?: ProjectNode,
): ProjectModelActionResult {
  if (violations.length > 0) {
    return { ok: false, violations };
  }
  const source: ModelSource = { files: [...draft].sort((a, b) => (a.name < b.name ? -1 : 1)) };
  const check = validateProjectSource(base.name, source);
  if (check.length > 0) {
    return {
      ok: false,
      violations: check.map((violation) => ({
        path: targetPath,
        message: `${violation.file}:${violation.line}: ${violation.message}`,
      })),
    };
  }
  return {
    ok: true,
    projectModel: assembleProjectModel({
      project: base.name,
      manifestSha256: base.manifestSha256,
      source,
      loaded: base.loaded,
      removed: extraRemoved === undefined ? base.removedNodes : [...base.removedNodes, extraRemoved],
    }),
  };
}

/** Разрешает обозначение типа по дереву: общая часть корня, затем имена
 *  перечислений и Сущностей той же модели; имя другой модели — отказ
 *  «в другом пакете», неизвестное — отказ «вне словаря». */
function resolveTypeByTree(
  tree: ProjectModel,
  model: ModelNode,
  designation: string,
  path: string,
  violations: ProjectModelActionViolation[],
): AttributeType | undefined {
  const common = parseCommonTypeDesignation(designation);
  if (common !== null) {
    return common;
  }
  const declared = (kind: 'entity' | 'enum'): boolean =>
    model.children.some((child) => child.kind === kind && child.name === designation);
  if (declared('enum')) {
    return { kind: 'enum', enumFullName: `${model.packageName}.${designation}` };
  }
  if (declared('entity')) {
    return { kind: 'identifier', idMessageFullName: `${model.packageName}.${designation}Id` };
  }
  const elsewhere = tree.models.some(
    (other) =>
      other !== model &&
      other.children.some((child) => (child.kind === 'entity' || child.kind === 'enum') && child.name === designation),
  );
  if (elsewhere) {
    violations.push({
      path,
      message: `тип ${designation} лежит в другом пакете: короткие имена разрешаются только внутри одной модели`,
    });
    return undefined;
  }
  violations.push({
    path,
    message: `тип вне словаря: ${designation} (допустимы скаляры словаря, Timestamp, Date, имя перечисления и имя Сущности той же модели)`,
  });
  return undefined;
}

/** Номер нового Атрибута или значения: на единицу больше наибольшего
 *  использованного у родителя, включая удалённые узлы этого родителя. */
function nextNumberOf(tree: ProjectModel, parent: ProjectNode): number {
  const numbers: number[] = [];
  for (const child of parent.children) {
    if (child.kind === 'attribute' || child.kind === 'enum-value') {
      numbers.push(child.number);
    }
  }
  for (const removedRoot of tree.removedNodes) {
    for (const node of walkProjectNode(removedRoot)) {
      if (
        (node.kind === 'attribute' || node.kind === 'enum-value') &&
        node.parent !== null &&
        node.parent.path === parent.path
      ) {
        numbers.push(node.number);
      }
    }
  }
  return Math.max(0, ...numbers) + 1;
}

/** Имя верхнего уровня занято Сущностью или перечислением любой модели —
 *  нарушение называет оба объявления. */
function schemaNameOccupied(tree: ProjectModel, name: string, newPath: string): ProjectModelActionViolation | null {
  for (const model of tree.models) {
    for (const child of model.children) {
      if (child.name !== name) {
        continue;
      }
      const what = child.kind === 'entity' ? 'Сущность' : 'перечисление';
      return {
        path: newPath,
        message: `имя элемента схемы ${name} занято: ${what} уже объявлено в ${child.path}, здесь — ${newPath}`,
      };
    }
  }
  return null;
}

function checkTopLevelName(
  violations: ProjectModelActionViolation[],
  name: string,
  what: string,
  path: string,
): void {
  if (!isPascalCase(name)) {
    violations.push({ path, message: `имя ${what} вне правила PascalCase: ${name}` });
  }
  if (isReservedTypeName(name)) {
    violations.push({ path, message: `имя занято обозначением типа: ${name}` });
  }
}

/** Копия удалённого поддерева: прежний состав, состояние «удалён»
 *  у каждого узла. Состав детей каждого вида известен по построению —
 *  приведение только подтверждает его типу. */
function markRemoved(node: ProjectNode): ProjectNode {
  switch (node.kind) {
    case 'project':
      return { ...node, state: 'removed', children: node.children.map(markRemoved) as ModelNode[] };
    case 'model':
      return { ...node, state: 'removed', children: node.children.map(markRemoved) };
    case 'entity':
      return { ...node, state: 'removed', children: node.children.map(markRemoved) as AttributeNode[] };
    case 'attribute':
      return { ...node, state: 'removed', children: [] };
    case 'enum':
      return { ...node, state: 'removed', children: node.children.map(markRemoved) as EnumValueNode[] };
    default:
      return { ...node, state: 'removed', children: [] };
  }
}

/** «Добавить ребёнка»: Создание модели и Редактирование — добавление
 *  в состав модели. */
function addAction(tree: ProjectModel, parentPath: string, input: ProjectModelActionInput): ProjectModelActionResult {
  const parent = findProjectNode(tree, parentPath);
  if (parent === null) {
    return refused(parentPath, `пути нет в дереве Модели проекта: ${parentPath}`);
  }
  const violations: ProjectModelActionViolation[] = [];
  const childPath = `${parentPath}/${input.name}`;

  if (input.kind === 'model') {
    if (parent.kind !== 'project') {
      return refused(childPath, `модель добавляется проекту, родитель — узел вида «${parent.kind}»`);
    }
    let namespace: ModuleNamespace;
    try {
      namespace = ModuleNamespace.from(tree.name, input.name);
    } catch (error) {
      return refused(childPath, error instanceof Error ? error.message : String(error));
    }
    if (tree.models.some((model) => model.name === input.name)) {
      violations.push({ path: childPath, message: `имя занято моделью проекта: ${input.name}` });
    }
    const draft = projectModelToDraft(tree);
    if (violations.length > 0) {
      return { ok: false, violations };
    }
    if (!draft.some((file) => file.name === namespace.modelFilePath)) {
      draft.push({ name: namespace.modelFilePath, package: namespace.packageName, messages: [], enums: [] });
    }
    return deriveTree(tree, draft, [], childPath);
  }

  if (input.kind === 'entity' || input.kind === 'enum') {
    if (parent.kind !== 'model') {
      return refused(childPath, `${input.kind === 'entity' ? 'Сущность' : 'перечисление'} добавляется модели, родитель — узел вида «${parent.kind}»`);
    }
    const what = input.kind === 'entity' ? 'Сущности' : 'перечисления';
    checkTopLevelName(violations, input.name, what, childPath);
    const occupied = schemaNameOccupied(tree, input.name, childPath);
    if (occupied !== null) {
      violations.push(occupied);
    }
    if (input.kind === 'enum') {
      const seen = new Set<string>();
      for (const rawValue of input.values) {
        if (!isUpperSnakeCase(rawValue)) {
          violations.push({ path: childPath, message: `имя значения перечисления вне правила верхнего регистра: ${rawValue}` });
          continue;
        }
        if (seen.has(rawValue)) {
          violations.push({ path: childPath, message: `значение ${rawValue} передано дважды` });
          continue;
        }
        seen.add(rawValue);
      }
    }
    const draft = projectModelToDraft(tree);
    if (violations.length > 0) {
      return { ok: false, violations };
    }
    const file = ensureModelDraftFile(draft, tree.name, parent);
    if (input.kind === 'entity') {
      const fullName = `${parent.packageName}.${input.name}`;
      file.messages.push(identifierDraft(input.name, parent.packageName));
      file.messages.push({
        name: input.name,
        fullName,
        line: 0,
        fields: [
          {
            name: 'id',
            number: 1,
            label: 'LABEL_OPTIONAL',
            type: 'TYPE_MESSAGE',
            typeName: `.${fullName}Id`,
            inOneof: false,
            line: 0,
          },
        ],
      });
    } else {
      file.enums.push({
        name: input.name,
        fullName: `${parent.packageName}.${input.name}`,
        line: 0,
        values: input.values.map((name, index) => ({ name, number: index + 1 })),
      });
    }
    return deriveTree(tree, draft, [], childPath);
  }

  if (input.kind === 'attribute') {
    if (parent.kind !== 'entity') {
      return refused(childPath, `Атрибут добавляется Сущности, родитель — узел вида «${parent.kind}»`);
    }
    if (!isSnakeCase(input.name)) {
      violations.push({ path: childPath, message: `имя Атрибута вне правила snake_case: ${input.name}` });
    }
    if (parent.children.some((child) => child.name === input.name)) {
      violations.push({ path: childPath, message: `Атрибут ${input.name} уже есть в Сущности ${parent.name}` });
    }
    const type = resolveTypeByTree(tree, parent.parent, input.type, childPath, violations);
    if (violations.length > 0 || type === undefined) {
      return { ok: false, violations };
    }
    const number = nextNumberOf(tree, parent);
    const draft = projectModelToDraft(tree);
    const file = draftFileByName(draft, parent.file);
    const message = draftMessageByName(file, parent.name);
    message.fields.push(attributeFieldDraft(input.name, number, type, input.optional === true));
    return deriveTree(tree, draft, [], childPath);
  }

  // enum-value
  if (parent.kind !== 'enum') {
    return refused(childPath, `значение добавляется перечислению, родитель — узел вида «${parent.kind}»`);
  }
  if (!isUpperSnakeCase(input.name)) {
    violations.push({ path: childPath, message: `имя значения перечисления вне правила верхнего регистра: ${input.name}` });
  }
  if (parent.children.some((child) => child.name === input.name)) {
    violations.push({ path: childPath, message: `значение ${input.name} уже есть в перечислении ${parent.name}` });
  }
  if (violations.length > 0) {
    return { ok: false, violations };
  }
  const number = nextNumberOf(tree, parent);
  const draft = projectModelToDraft(tree);
  const file = draftFileByName(draft, parent.file);
  draftEnumByName(file, parent.name).values.push({ name: input.name, number });
  return deriveTree(tree, draft, [], childPath);
}

/** «Удалить»: модель со всем составом, Сущность с Атрибутами, Атрибут,
 *  перечисление, значение. Корень, Атрибут id и последняя модель защищены;
 *  висячая ссылка — отказ с именами ссылающихся Атрибутов. */
function removeAction(tree: ProjectModel, path: string): ProjectModelActionResult {
  const node = findProjectNode(tree, path);
  if (node === null) {
    return refused(path, `пути нет в дереве Модели проекта: ${path}`);
  }
  if (node.kind === 'project') {
    return refused(path, 'корень проекта защищён от удаления');
  }
  if (node.kind === 'attribute' && node.name === 'id') {
    return refused(path, 'Атрибут id защищён от удаления: Сущность без идентификатора не собирается');
  }
  if (node.kind === 'model' && tree.models.length === 1) {
    return refused(path, 'последняя модель проекта защищена от удаления: модуль без моделей не собирается');
  }
  if (node.kind === 'entity' || node.kind === 'enum') {
    const model = node.parent;
    const danglingName =
      node.kind === 'entity' ? `${model.packageName}.${node.name}Id` : `${model.packageName}.${node.name}`;
    const refs: string[] = [];
    for (const candidate of walkProjectNode(model)) {
      if (candidate.kind !== 'attribute' || candidate.path.startsWith(`${path}/`)) {
        continue;
      }
      const type = candidate.type;
      if (node.kind === 'entity' && type.kind === 'identifier' && type.idMessageFullName === danglingName) {
        refs.push(`${candidate.parent.name}.${candidate.name}`);
      }
      if (node.kind === 'enum' && type.kind === 'enum' && type.enumFullName === danglingName) {
        refs.push(`${candidate.parent.name}.${candidate.name}`);
      }
    }
    if (refs.length > 0) {
      return refused(path, `удаление оставляет висячую ссылку: ${refs.join(', ')}`);
    }
  }

  const draft = projectModelToDraft(tree);
  switch (node.kind) {
    case 'model': {
      for (let index = draft.length - 1; index >= 0; index -= 1) {
        if (draft[index].package === node.packageName) {
          draft.splice(index, 1);
        }
      }
      break;
    }
    case 'entity': {
      const file = draftFileByName(draft, node.file);
      file.messages = file.messages.filter(
        (message) => message.name !== node.name && message.name !== `${node.name}Id`,
      );
      break;
    }
    case 'attribute': {
      const entity = node.parent;
      const file = draftFileByName(draft, entity.file);
      const message = draftMessageByName(file, entity.name);
      message.fields = message.fields.filter((field) => field.name !== node.name);
      break;
    }
    case 'enum': {
      const file = draftFileByName(draft, node.file);
      file.enums = file.enums.filter((en) => en.name !== node.name);
      break;
    }
    default: {
      const en = node.parent;
      const file = draftFileByName(draft, en.file);
      const draftEnum = draftEnumByName(file, en.name);
      draftEnum.values = draftEnum.values.filter((value) => value.name !== node.name);
      break;
    }
  }
  return deriveTree(tree, draft, [], path, markRemoved(node));
}

/** «Изменить Атрибут»: тип и обязательность, номер прежний; Атрибут id
 *  защищён. */
function changeAction(tree: ProjectModel, path: string, input: AttributeChangeInput): ProjectModelActionResult {
  const node = findProjectNode(tree, path);
  if (node === null) {
    return refused(path, `пути нет в дереве Модели проекта: ${path}`);
  }
  if (node.kind !== 'attribute') {
    return refused(path, `изменение применяется к Атрибуту, узел имеет вид «${node.kind}»`);
  }
  if (node.name === 'id') {
    return refused(path, 'Атрибут id защищён от изменения: идентификатор Сущности не меняется');
  }
  const violations: ProjectModelActionViolation[] = [];
  let type = node.type;
  if (input.type !== undefined) {
    const resolved = resolveTypeByTree(tree, node.parent.parent, input.type, path, violations);
    if (resolved !== undefined) {
      type = resolved;
    }
  }
  if (violations.length > 0) {
    return { ok: false, violations };
  }
  const optional = input.optional ?? node.optional;
  const draft = projectModelToDraft(tree);
  const file = draftFileByName(draft, node.parent.file);
  const message = draftMessageByName(file, node.parent.name);
  const fieldIndex = message.fields.findIndex((field) => field.name === node.name);
  message.fields[fieldIndex] = attributeFieldDraft(node.name, node.number, type, optional);
  return deriveTree(tree, draft, [], path);
}

// -- Перечень изменений -----------------------------------------------------

const ELEMENT_TYPE_NAMES: Readonly<Record<ProjectNodeKind, ProjectModelChange['elementType']>> = {
  project: 'модель',
  model: 'модель',
  entity: 'сущность',
  attribute: 'поле',
  enum: 'перечисление',
  'enum-value': 'значение',
};

function changeEntryOf(node: ProjectNode, action: ProjectModelChange['action']): ProjectModelChange {
  return {
    model: node.path.split('/')[1] ?? '',
    scope: node.kind === 'model' ? 'модель' : 'состав модели',
    elementType: ELEMENT_TYPE_NAMES[node.kind],
    path: node.path,
    name: node.name,
    action,
    node,
    ...(node.kind === 'attribute' && node.state === 'changed' && node.previous !== undefined
      ? { previous: node.previous }
      : {}),
  };
}

/** Перечень изменений — сравнением загруженного и текущего дерева по пути:
 *  добавленные и изменённые узлы текущего дерева, удалённые поддеревья —
 *  узлы, существовавшие при загрузке и не вернувшиеся в дерево. Порядок —
 *  по имени модели, затем по пути узла. */
function projectModelChanges(tree: ProjectModel): readonly ProjectModelChange[] {
  const loaded = tree.loaded;
  if (loaded === tree) {
    return [];
  }
  const entries: ProjectModelChange[] = [];
  for (const removedRoot of tree.removedNodes) {
    for (const node of walkProjectNode(removedRoot)) {
      if (loaded.find(node.path) === null) {
        continue; // не существовал при загрузке — шума нет
      }
      if (tree.find(node.path) !== null) {
        continue; // путь вернулся в дерево
      }
      entries.push(changeEntryOf(node, 'удалено'));
    }
  }
  for (const node of tree.walk()) {
    if (node === tree) {
      continue;
    }
    if (node.state === 'added') {
      entries.push(changeEntryOf(node, 'добавлено'));
    } else if (node.state === 'changed') {
      entries.push(changeEntryOf(node, 'изменено'));
    }
  }
  entries.sort((a, b) =>
    a.model !== b.model ? (a.model < b.model ? -1 : 1) : a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  return entries;
}
