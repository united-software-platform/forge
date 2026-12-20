// Разобранные объявления модуля proto/ — вход правил Домена.
// Нейтральные типы: без привязки к формату buf и к целевым системам.

export interface SourceField {
  /** Имя поля proto. */
  readonly name: string;
  /** Номер поля в сообщении. */
  readonly number: number;
  /** Метка поля: LABEL_OPTIONAL, LABEL_REPEATED, ... */
  readonly label: string;
  /** Тип поля: TYPE_STRING, TYPE_MESSAGE, ... */
  readonly type: string;
  /** Полное имя типа для сообщений и перечислений: '.forge.example.OrderId'. */
  readonly typeName?: string;
  /** Поле объявлено с optional в proto3 — синтетический oneof. */
  readonly proto3Optional?: boolean;
  /** Поле входит в oneof-объявление (включая синтетическое). */
  readonly inOneof: boolean;
  /** Тип поля — синтезированное сообщение map-entry. */
  readonly mapEntryTarget?: boolean;
  /** Строка объявления поля, 1-based. */
  readonly line: number;
}

export interface SourceMessage {
  /** Короткое имя сообщения: Order. */
  readonly name: string;
  /** Полное имя с пакетом: forge.example.Order. */
  readonly fullName: string;
  readonly fields: readonly SourceField[];
  /** Строка объявления сообщения, 1-based. */
  readonly line: number;
}

export interface SourceEnumValue {
  readonly name: string;
  readonly number: number;
}

export interface SourceEnum {
  /** Короткое имя перечисления: OrderStatus. */
  readonly name: string;
  /** Полное имя с пакетом: forge.example.OrderStatus. */
  readonly fullName: string;
  readonly values: readonly SourceEnumValue[];
  /** Строка объявления перечисления, 1-based. */
  readonly line: number;
}

export interface SourceFile {
  /** Имя файла относительно модуля: experience/example/v1/example.proto. */
  readonly name: string;
  /** Пакет файла; пустая строка — пакет не объявлен. */
  readonly package: string;
  readonly messages: readonly SourceMessage[];
  readonly enums: readonly SourceEnum[];
}

export interface ModelSource {
  readonly files: readonly SourceFile[];
}
