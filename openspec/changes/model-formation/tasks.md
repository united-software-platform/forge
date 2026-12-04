# Tasks

Реализация Инструмента формирования модели по [design.md](./design.md) и дельтам спек — [model-formation](./specs/model-formation/spec.md) и [model-validation](./specs/model-validation/spec.md); в каждой задаче назван способ проверки.

---

## Навигация

- [1. Общий код и каркас модуля](#1-общий-код-и-каркас-модуля)
- [2. Домен](#2-домен)
- [3. Приложение](#3-приложение)
- [4. Инфраструктура и команда](#4-инфраструктура-и-команда)
- [5. Задачи mise и «рабочая»](#5-задачи-mise-и-рабочая)
- [6. Документация и сквозная проверка](#6-документация-и-сквозная-проверка)
- [Workflow follow-up](#workflow-follow-up)
- [Версионирование](#версионирование)

---

## 1. Общий код и каркас модуля

- [x] 1.1 Завести каталоги `src/model-formation/domain`, `application`, `infrastructure` и ресурс `infrastructure/scaffold/date.proto` — копию файла из `vendor/` учебного проекта (D9). Проверка: ресурс существует и совпадает с учебным байт в байт.
- [x] 1.2 Расширить общий код Модели данных: в `src/data-model/domain/source.ts` объявить `SourceField.number` и `SourceFile.package`, в `BufModelReader` заполнить их из дескрипторов (D5). Проверка: `npx tsc --noEmit` без ошибок; `node --test tests/apply-data-output/ tests/db-model-verification/` — 93 теста зелёные.

## 2. Домен

- [x] 2.1 Написать `domain/names.ts` — правила имён Сущности, перечисления, Атрибута, значения и пакета, занятые обозначения `Timestamp` и `Date` (D2). Проверка: `node --test tests/model-formation/plan.test.ts` — сценарии требования «Имена» и «Имя пакета вне правил».
- [x] 2.2 Написать `domain/plan.ts` — четыре функции плана с проверками занятости, существования, типа в словаре, следующего номера и пакета (D2, D7). Проверка: `node --test tests/model-formation/plan.test.ts` зелёный — сценарии о занятых именах, отсутствии Сущности и перечисления, типе вне словаря, номерах поля и значения, нескольких пакетах.
- [x] 2.3 Объявить `domain/draft-writer.ts` — контракт записи черновика `ModelDraftWriter` (D3). Проверка: `npx tsc --noEmit` без ошибок.

## 3. Приложение

- [x] 3.1 Объявить `application/contracts.ts` — входные и выходные контракты шести команд и порты `DraftValidator`, `ProjectStateReader`, `Reporter` (D3). Проверка: `npx tsc --noEmit` без ошибок.
- [x] 3.2 Написать `application/edit-draft.ts` и шесть сценариев с единственной операцией `execute` (D1). Проверка: `node --test tests/model-formation/use-cases.test.ts` с подменными портами зелёный — отказ по аргументам не вызывает запись; не прошедшая пост-проверка вызывает возврат файла; `check` возвращает перечень нарушений; `init` при существующем модуле возвращает нарушение.

## 4. Инфраструктура и команда

- [x] 4.1 Написать `infrastructure/buf.ts` — вызовы lint, build и format с разбором диагностик — и `infrastructure/draft-validator.ts` (D4). Проверка: `node --test tests/model-formation/check.test.ts` зелёный — сценарии дельты `model-validation`: пустой модуль, модель без нарушений, файл без пакета, ошибка компиляции, Сущность без `id`, тип вне словаря, неизвестная ссылка.
- [x] 4.2 Написать `infrastructure/file-draft-writer.ts` и `infrastructure/proto-file-editor.ts` — запись по дескрипторам, форматирование до и после, импорты, возврат файла (D6, D7). Проверка: `node --test tests/model-formation/commands.test.ts` зелёный — сценарии записи дельты `model-formation`: Сущность, Атрибут с номером и `optional`, обозначения типов и импорты, перечисление, значение, расположение, канонический вид, прочие файлы, воспроизводимость, рукописная раскладка.
- [x] 4.3 Написать `infrastructure/scaffold-writer.ts` и `infrastructure/project-state-reader.ts` — `init` с предусловиями и ресурсами (D9). Проверка: `node --test tests/model-formation/scaffold.test.ts` зелёный — сценарии требований «Подготовка новой модели» и «Дата без реестра пакетов».
- [x] 4.4 Написать `infrastructure/stdout-reporter.ts` и `cli.ts` со строгим разбором аргументов и кодами 0, 1, 2 (D8). Проверка: `node --test tests/model-formation/cli.test.ts` зелёный — неизвестная команда и неизвестный аргумент дают код 2; успех даёт код 0 и строку с файлом; отказ даёт код 1 и причину в stderr; без `buf` в `PATH` — код 2.
- [x] 4.5 Сверить типы и тесты модуля целиком. Проверка: `npx tsc --noEmit && node --test tests/model-formation/` без ошибок и без служб.

## 5. Задачи mise и «рабочая»

- [x] 5.1 Параметризовать `tests/support/apply-training-project.ts` необязательным каталогом проекта, по умолчанию — учебный (D11). Проверка: `mise run model-apply-data-check` и `mise run model-db-verify-check` зелёные, префиксы `forge_apply_data_check_` и `forge_db_verify_check_` прежние.
- [x] 5.2 Написать `tests/model-formation/working-check.ts` — четыре шага «рабочей» (D11). Проверка: на службах окружения проходит; после прогона базы `forge_form_check_pg` и индексов `forge_form_check_*` нет.
- [x] 5.3 Добавить в `mise.toml` задачи `model-form`, `model-check` и `model-form-check` (D10). Проверка: `mise tasks ls` называет три задачи; `mise run model-check` в forge даёт сообщение о пустом модуле и код 0; `mise run model-form -- tests/apply-data-output/project check` даёт код 0.

## 6. Документация и сквозная проверка

- [x] 6.1 Обновить `CONTRIBUTING.md`: модули `src/model-formation/` и `tests/model-formation/`, ресурс `date.proto`, команды проверки и формирования, строка версии. Проверка: команды из документа запускаются как записано.
- [x] 6.2 Итоговая проверка. Проверка: `mise run model-check && mise run model-form-check && mise run model-apply-data-check && mise run model-db-verify-check` зелёные; эталоны `tests/apply-data-output/project/expected/` не менялись; `git status --short` показывает только файлы этого изменения.

## Workflow follow-up

- Коммит — по явной команде пользователя (GIT-015).
- Архивация изменения — после проверки реализации: при архивации дельта `model-validation` попадает в главную спеку.
- `design.md` активного изменения `apply-data-output` не правится — артефакт соседнего изменения.

---

## Версионирование

| Версия | Дата | Задача | Агент | Модель | Описание изменений |
|--------|------|--------|-------|--------|--------------------|
| 1.0.0 | 2026-12-04 | FRGT-009: создать Инструмент формирования модели | ZCode | GLM-5.4 | Начальное создание: шесть групп, 17 задач — общий код и каркас модуля, Домен, Приложение, инфраструктура и команда, задачи mise и «рабочая», документация и сквозная проверка; каждая задача со способом проверки |
