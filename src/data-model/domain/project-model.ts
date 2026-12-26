// Модель проекта — полное дерево структуры проекта-потребителя: проект,
// модели проекта с их Сущностями, Атрибутами и перечислениями. Единый
// интерфейс узла — вид, имя, путь от корня, родитель и дети — поиск и обход
// работают с любым узлом одинаково. Узлы неизменяемы: действия над деревом
// строят новое, не трогая загруженное. Дерево — рабочее представление
// на время вызова: единственное хранимое описание — proto, дерево собирается
// заново из модуля.

import type { AttributeType, DomainAttribute } from './model.ts';
import type { ModelSource } from './source.ts';
import type { Violation } from './violation.ts';
import { compareViolations } from './violation.ts';
import { buildModel, isIdentifierMessage } from './rules.ts';
import { ModuleNamespace } from './names.ts';

/** Вид узла дерева Модели проекта. */
export type ProjectNodeKind =
  | 'project'
  | 'model'
  | 'entity'
  | 'attribute'
  | 'enum'
  | 'enum-value';

/** Узел дерева Модели проекта — единый интерфейс любого вида. Путь —
 *  сегменты через «/» от корня: shop/order/Order/status. Лист без детей
 *  возвращает пустой перечень. */
export interface ProjectNode {
  readonly kind: ProjectNodeKind;
  readonly name: string;
  /** Путь от корня: сегменты через «/», начинается именем проекта. */
  readonly path: string;
  readonly parent: ProjectNode | null;
  readonly children: readonly ProjectNode[];
}

/** Корень дерева — проект: имя проекта, модели проекта и сумма манифеста
 *  Версии модели, по которой дерево собрано. Поиск по пути и обход —
 *  от корня, одинаково для узлов любого вида. */
export interface ProjectModel extends ProjectNode {
  readonly kind: 'project';
  readonly name: string;
  readonly parent: null;
  /** Сумма манифеста Версии модели, по которой собрано дерево. */
  readonly manifestSha256: string;
  /** Модели проекта — дети корня. */
  readonly models: readonly ModelNode[];
  /** Узел по пути от корня; несуществующий путь — null. */
  find(path: string): ProjectNode | null;
  /** Обход дерева от корня вглубь: родитель раньше детей, каждый узел
   *  один раз. */
  walk(): readonly ProjectNode[];
}

/** Модель проекта — пакет модуля `<проект>.<модель>.v1`: имя — сегмент
 *  пакета, подчёркивания заменены дефисами, как у имени модели открытия
 *  Изменения модели. Дети — Сущности и перечисления. */
export interface ModelNode extends ProjectNode {
  readonly kind: 'model';
  readonly parent: ProjectModel;
  /** Пакет модуля: shop.order_item.v1. */
  readonly packageName: string;
  /** Файлы пакета — путями относительно модуля. */
  readonly files: readonly string[];
}

/** Сущность модели проекта. Дети — Атрибуты; `id` — первым. */
export interface EntityNode extends ProjectNode {
  readonly kind: 'entity';
  readonly parent: ModelNode;
  /** Файл объявления — относительно модуля. */
  readonly file: string;
}

/** Атрибут Сущности: тип словаря, обязательность и номер поля — из модуля. */
export interface AttributeNode extends ProjectNode {
  readonly kind: 'attribute';
  readonly parent: EntityNode;
  readonly type: AttributeType;
  readonly optional: boolean;
  /** Номер поля в сообщении. */
  readonly number: number;
}

/** Перечисление модели проекта. Дети — значения без нулевого. */
export interface EnumNode extends ProjectNode {
  readonly kind: 'enum';
  readonly parent: ModelNode;
  /** Файл объявления — относительно модуля. */
  readonly file: string;
}

/** Значение перечисления — без нулевого (..._UNSPECIFIED), с номером
 *  из модуля. */
export interface EnumValueNode extends ProjectNode {
  readonly kind: 'enum-value';
  readonly parent: EnumNode;
  readonly number: number;
}

/** Обход вглубь от узла: узел раньше детей, братья — в порядке детей. */
export function walkProjectNode(node: ProjectNode, into: ProjectNode[] = []): readonly ProjectNode[] {
  into.push(node);
  for (const child of node.children) {
    walkProjectNode(child, into);
  }
  return into;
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
    current = current.children.find((child) => child.name === segment) ?? null;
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
  const violations: Violation[] = [...namespaceViolations(project, source)];
  const checked = buildModel(source);
  violations.push(...checked.violations);
  if (violations.length > 0) {
    violations.sort(compareViolations);
    return { projectModel: null, violations };
  }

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
  for (const entity of checked.model.entities) {
    attributesByEntity.set(entity.fullName, new Map(entity.attributes.map((attribute) => [attribute.name, attribute])));
  }

  const modelChildren: ModelNode[] = [];
  const root: ProjectModel = {
    kind: 'project',
    name: project,
    path: project,
    parent: null,
    children: modelChildren,
    manifestSha256,
    models: modelChildren,
    find: (path: string): ProjectNode | null => findProjectNode(root, path),
    walk: (): readonly ProjectNode[] => walkProjectNode(root),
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
        const valueChildren: EnumValueNode[] = [];
        const enumNode: EnumNode = {
          kind: 'enum',
          name: declaration.name,
          path: `${modelNode.path}/${declaration.name}`,
          parent: modelNode,
          children: valueChildren,
          file: declaration.file,
        };
        children.push(enumNode);
        // Нулевое значение (..._UNSPECIFIED) в дерево не входит.
        for (const value of declaration.en.values.filter((value) => value.number !== 0)) {
          const valueNode: EnumValueNode = {
            kind: 'enum-value',
            name: value.name,
            path: `${enumNode.path}/${value.name}`,
            parent: enumNode,
            children: [],
            number: value.number,
          };
          valueChildren.push(valueNode);
        }
        continue;
      }

      const attributeChildren: AttributeNode[] = [];
      const entityNode: EntityNode = {
        kind: 'entity',
        name: declaration.name,
        path: `${modelNode.path}/${declaration.name}`,
        parent: modelNode,
        children: attributeChildren,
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
        const attributeNode: AttributeNode = {
          kind: 'attribute',
          name: field.name,
          path: `${entityNode.path}/${field.name}`,
          parent: entityNode,
          children: [],
          type: domainAttribute.type,
          optional: domainAttribute.optional,
          number: field.number,
        };
        attributeChildren.push(attributeNode);
      }
    }
  }

  return { projectModel: root, violations: [] };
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
