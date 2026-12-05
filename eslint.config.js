// Проверка границ кода src/: направление зависимостей между слоями
// и контекстами, запрет чужих внутренностей, инверсия зависимостей.
// Спека способности architecture-boundaries изменения context-boundaries.
// Самопроверка правил — задачей mise arch-lint; здесь только конфиг.
import { builtinModules } from 'node:module';
import tsParser from '@typescript-eslint/parser';
import boundariesPlugin from 'eslint-plugin-boundaries';
import pkg from './package.json' with { type: 'json' };

// Разрешённые внешние модули читаются из манифеста зависимостей проекта:
// declared — dependencies и devDependencies, core — встроенные модули node.
// Правило external сверяет импорты с этим списком: пакет вне манифеста —
// нарушение, вторая копия перечня не заводится.
const declaredPackages = [
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.devDependencies ?? {}),
];
const coreModules = builtinModules.flatMap((name) => [name, `node:${name}`]);

export default [
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parser: tsParser,
      sourceType: 'module',
      ecmaVersion: 'latest',
    },
    plugins: {
      boundaries: boundariesPlugin,
    },
    settings: {
      'boundaries/root-path': import.meta.dirname,
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
        },
      },
      // Классификация элементов. Порядок от частного к общему:
      // первый совпавший дескриптор задаёт тип элемента. Файл, не попавший
      // ни в один элемент, даёт no-unknown-files — известные места:
      // слои контекстов, файл команды, публичный вход, служебный код.
      'boundaries/elements': [
        // Служебный код — не контекст: src/shared/**, включая его index.ts.
        { type: 'shared-code', pattern: 'src/shared' },
        // Файл команды контекста: src/<context>/cli.ts.
        // mode: 'file' необходим: паттерны элементов совпадают с каталогами,
        // без него cli.ts попадает в родительский элемент context.
        { type: 'cli', pattern: 'src/*/cli.ts', capture: ['context'], mode: 'file' },
        // Публичный вход контекста: src/<context>/index.ts.
        { type: 'entry', pattern: 'src/*/index.ts', capture: ['context'], mode: 'file' },
        // Слои внутри контекста: src/<context>/{domain,application,infrastructure}.
        { type: 'domain', pattern: 'src/*/domain', capture: ['context'] },
        { type: 'application', pattern: 'src/*/application', capture: ['context'] },
        { type: 'infrastructure', pattern: 'src/*/infrastructure', capture: ['context'] },
      ],
    },
    rules: {
      // Каждый файл src/ относится к известному месту.
      'boundaries/no-unknown-files': [2],
      // Импорт указывает на известное место: локальная цель попадает
      // в классификацию элементов или файлов.
      'boundaries/no-unknown-dependencies': [2],
      // Внешний пакет объявлен в манифесте зависимостей проекта;
      // встроенные модули node доступны всем слоям. Сообщение правила
      // называет источник импорта — имя пакета.
      'boundaries/external': [
        2,
        {
          default: 'disallow',
          policies: [
            {
              from: { element: { type: '*' } },
              allow: [...declaredPackages, ...coreModules],
            },
          ],
        },
      ],
      'boundaries/dependencies': [
        2,
        {
          // Проверять происхождение любого элемента, а не только перечисленные.
          checkAllOrigins: true,
          // Всё, что не запрещено политикой явно, разрешено.
          default: 'allow',
          policies: [
            // Слои: домен не зависит от приложения и инфраструктуры.
            {
              from: { element: { type: 'domain' } },
              disallow: { to: { element: { type: ['application', 'infrastructure'] } } },
              message:
                'Домен ({{from.element.captured.context}}) импортирует слой {{to.element.types}} ({{to.element.captured.context}})',
            },
            // Слои: приложение не зависит от инфраструктуры; обратное разрешено.
            {
              from: { element: { type: 'application' } },
              disallow: { to: { element: { type: 'infrastructure' } } },
              message:
                'Приложение ({{from.element.captured.context}}) импортирует инфраструктуру ({{to.element.captured.context}})',
            },
            // Файл команды зависит от домена только через приложение.
            {
              from: { element: { type: 'cli' } },
              disallow: { to: { element: { type: 'domain' } } },
              message:
                'Файл команды ({{from.element.captured.context}}) импортирует домен напрямую ({{to.element.captured.context}})',
            },
            // Чужой контекст импортируется только через публичный вход.
            {
              from: { element: { type: ['domain', 'application', 'infrastructure', 'cli', 'entry'] } },
              disallow: {
                to: {
                  element: {
                    type: ['domain', 'application', 'infrastructure', 'cli'],
                    captured: { context: '!{{from.element.captured.context}}' },
                  },
                },
              },
              message:
                'Чужой контекст: "{{from.element.captured.context}}" импортирует внутренности "{{to.element.captured.context}}" — только публичный вход',
            },
            // Карта направлений: контекст Модели данных ни от кого не зависит.
            {
              from: {
                element: {
                  type: ['domain', 'application', 'infrastructure', 'cli', 'entry'],
                  captured: { context: 'data-model' },
                },
              },
              disallow: {
                to: {
                  element: {
                    type: 'entry',
                    captured: { context: ['data-modeling', 'verification', 'apply'] },
                  },
                },
              },
              message:
                'Карта направлений: контекст Модели данных (data-model) не зависит от других контекстов, найден импорт "{{to.element.captured.context}}"',
            },
            // Карта направлений: Накат зависит только от Модели данных.
            {
              from: {
                element: {
                  type: ['domain', 'application', 'infrastructure', 'cli', 'entry'],
                  captured: { context: 'apply' },
                },
              },
              disallow: {
                to: {
                  element: {
                    type: 'entry',
                    captured: { context: ['data-modeling', 'verification'] },
                  },
                },
              },
              message:
                'Карта направлений: Накат (apply) зависит только от Модели данных (data-model), найден импорт "{{to.element.captured.context}}"',
            },
            // Карта направлений: Сверка зависит от Наката и Модели данных.
            {
              from: {
                element: {
                  type: ['domain', 'application', 'infrastructure', 'cli', 'entry'],
                  captured: { context: 'verification' },
                },
              },
              disallow: {
                to: {
                  element: {
                    type: 'entry',
                    captured: { context: 'data-modeling' },
                  },
                },
              },
              message:
                'Карта направлений: Сверка (verification) не зависит от Моделирования данных (data-modeling)',
            },
            // Карта направлений: Моделирование данных зависит от Сверки и Модели данных.
            {
              from: {
                element: {
                  type: ['domain', 'application', 'infrastructure', 'cli', 'entry'],
                  captured: { context: 'data-modeling' },
                },
              },
              disallow: {
                to: {
                  element: {
                    type: 'entry',
                    captured: { context: 'apply' },
                  },
                },
              },
              message:
                'Карта направлений: Моделирование данных (data-modeling) не зависит от Наката (apply)',
            },
            // Служебный код не импортирует контексты; обратное разрешено.
            {
              from: { element: { type: 'shared-code' } },
              disallow: {
                to: {
                  element: { type: ['domain', 'application', 'infrastructure', 'cli', 'entry'] },
                },
              },
              message: 'Служебный код (shared) не импортирует контексты',
            },
            // Инверсия зависимостей: внутренние слои не знают внешних механизмов.
            {
              from: { element: { type: ['domain', 'application'] } },
              disallow: { to: { module: { origin: ['external', 'core'] } } },
              message:
                '{{from.element.types}} ({{from.element.captured.context}}) импортирует внешний модуль {{to.module.source}} — только инфраструктура и файл команды',
            },
          ],
        },
      ],
    },
  },
];
