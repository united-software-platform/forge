// Проверка границ кода src/ в раскладке деревом: корень src/data-model/,
// операции и служебный каталог внутри корня. Направление зависимостей между
// слоями и операциями, запрет чужих внутренностей, инверсия зависимостей.
// Спеки способности architecture-boundaries изменений context-boundaries,
// subject-root-layout, work-order-mcp и model-versioning. Самопроверка
// правил — задачей mise arch-lint; здесь только конфиг.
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
      // Классификация элементов двух уровней, от частного к общему:
      // первый совпавший дескриптор задаёт тип элемента. Корень именуется
      // в шаблонах буквально, известные операции — закрытым перечнем:
      // каталог или файл вне известных мест не классифицируется и ловится
      // правилом no-unknown-files — верхний уровень помимо корня,
      // неизвестная операция, файл команды в корне.
      'boundaries/elements': [
        // Служебный каталог внутри корня: src/data-model/shared, включая его index.ts.
        { type: 'shared-code', pattern: 'src/data-model/shared' },
        // Файл команды операции: src/data-model/<операция>/cli.ts.
        { type: 'cli', pattern: 'src/data-model/{data-modeling,verification,apply,tools,versioning}/cli.ts', capture: ['operation'], mode: 'file' },
        // Публичный вход операции: src/data-model/<операция>/index.ts.
        { type: 'entry', pattern: 'src/data-model/{data-modeling,verification,apply,tools,versioning}/index.ts', capture: ['operation'], mode: 'file' },
        // Слои операции: src/data-model/<операция>/{domain,application,infrastructure}.
        { type: 'domain', pattern: 'src/data-model/{data-modeling,verification,apply,tools,versioning}/domain', capture: ['operation'] },
        { type: 'application', pattern: 'src/data-model/{data-modeling,verification,apply,tools,versioning}/application', capture: ['operation'] },
        { type: 'infrastructure', pattern: 'src/data-model/{data-modeling,verification,apply,tools,versioning}/infrastructure', capture: ['operation'] },
        // Публичный вход корня: src/data-model/index.ts.
        { type: 'root-entry', pattern: 'src/data-model/index.ts', mode: 'file' },
        // Слои корня: src/data-model/{domain,application,infrastructure}.
        { type: 'root-domain', pattern: 'src/data-model/domain' },
        { type: 'root-application', pattern: 'src/data-model/application' },
        { type: 'root-infrastructure', pattern: 'src/data-model/infrastructure' },
      ],
    },
    rules: {
      // Каждый файл src/ относится к известному месту.
      'boundaries/no-unknown-files': [2],
      // Импорт указывает на известное место: локальная цель попадает
      // в классификацию элементов или файлов.
      'boundaries/no-unknown-dependencies': [2],
      // Внешний пакет объявлен в манифесте зависимостей проекта;
      // встроенные модули node доступны всем слоям.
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
            // Слои операции: домен не зависит от приложения и инфраструктуры.
            {
              from: { element: { type: 'domain' } },
              disallow: { to: { element: { type: ['application', 'infrastructure'] } } },
              message:
                'Домен ({{from.element.captured.operation}}) импортирует слой {{to.element.types}} ({{to.element.captured.operation}})',
            },
            // Слои корня: домен корня не зависит от приложения и инфраструктуры корня.
            {
              from: { element: { type: 'root-domain' } },
              disallow: { to: { element: { type: ['root-application', 'root-infrastructure'] } } },
              message: 'Домен корня импортирует слой {{to.element.types}} корня',
            },
            // Приложение не зависит от инфраструктуры — оба уровня.
            {
              from: { element: { type: ['application', 'root-application'] } },
              disallow: { to: { element: { type: ['infrastructure', 'root-infrastructure'] } } },
              message:
                'Приложение ({{from.element.captured.operation}}) импортирует инфраструктуру ({{to.element.captured.operation}})',
            },
            // Файл команды операции зависит от домена только через приложение.
            {
              from: { element: { type: 'cli' } },
              disallow: { to: { element: { type: 'domain' } } },
              message:
                'Файл команды ({{from.element.captured.operation}}) импортирует домен напрямую ({{to.element.captured.operation}})',
            },
            // Чужая операция импортируется только через публичный вход.
            {
              from: { element: { type: ['domain', 'application', 'infrastructure', 'cli', 'entry'] } },
              disallow: {
                to: {
                  element: {
                    type: ['domain', 'application', 'infrastructure', 'cli'],
                    captured: { operation: '!{{from.element.captured.operation}}' },
                  },
                },
              },
              message:
                'Чужая операция: "{{from.element.captured.operation}}" импортирует внутренности "{{to.element.captured.operation}}" — только публичный вход',
            },
            // Операция импортирует корень только через его публичный вход.
            {
              from: { element: { type: ['domain', 'application', 'infrastructure', 'cli', 'entry'] } },
              disallow: { to: { element: { type: ['root-domain', 'root-application', 'root-infrastructure'] } } },
              message:
                'Операция "{{from.element.captured.operation}}" импортирует внутренности корня — только публичный вход',
            },
            // Корень не зависит от операций.
            {
              from: { element: { type: ['root-domain', 'root-application', 'root-infrastructure', 'root-entry'] } },
              disallow: {
                to: {
                  element: { type: ['domain', 'application', 'infrastructure', 'cli', 'entry'] },
                },
              },
              message:
                'Корень не зависит от операций, найден импорт "{{to.element.captured.operation}}"',
            },
            // Карта направлений: Накат зависит только от Модели данных.
            {
              from: {
                element: {
                  type: ['domain', 'application', 'infrastructure', 'cli', 'entry'],
                  captured: { operation: 'apply' },
                },
              },
              disallow: {
                to: {
                  element: {
                    type: 'entry',
                    captured: { operation: ['data-modeling', 'verification', 'tools'] },
                  },
                },
              },
              message:
                'Карта направлений: Накат (apply) зависит только от Модели данных, найден импорт "{{to.element.captured.operation}}"',
            },
            // Карта направлений: Сверка зависит от Наката и Модели данных.
            {
              from: {
                element: {
                  type: ['domain', 'application', 'infrastructure', 'cli', 'entry'],
                  captured: { operation: 'verification' },
                },
              },
              disallow: {
                to: {
                  element: {
                    type: 'entry',
                    captured: { operation: ['data-modeling', 'tools'] },
                  },
                },
              },
              message:
                'Карта направлений: Сверка (verification) не зависит от Моделирования данных и Инструмента, найден импорт "{{to.element.captured.operation}}"',
            },
            // Карта направлений: Моделирование данных зависит от Сверки и Модели данных.
            {
              from: {
                element: {
                  type: ['domain', 'application', 'infrastructure', 'cli', 'entry'],
                  captured: { operation: 'data-modeling' },
                },
              },
              disallow: {
                to: {
                  element: {
                    type: 'entry',
                    captured: { operation: ['apply', 'tools'] },
                  },
                },
              },
              message:
                'Карта направлений: Моделирование данных (data-modeling) не зависит от Наката и Инструмента, найден импорт "{{to.element.captured.operation}}"',
            },
            // Карта направлений: Версионирование зависит от Наката и Модели данных.
            {
              from: {
                element: {
                  type: ['domain', 'application', 'infrastructure', 'cli', 'entry'],
                  captured: { operation: 'versioning' },
                },
              },
              disallow: {
                to: {
                  element: {
                    type: 'entry',
                    captured: { operation: ['data-modeling', 'verification', 'tools'] },
                  },
                },
              },
              message:
                'Карта направлений: Версионирование (versioning) не зависит от Моделирования данных, Сверки и Инструмента, найден импорт "{{to.element.captured.operation}}"',
            },
            // Карта направлений: Инструмент не импортирует операции — он вызывает
            // их команды процессами.
            {
              from: {
                element: {
                  type: ['domain', 'application', 'infrastructure', 'cli', 'entry'],
                  captured: { operation: 'tools' },
                },
              },
              disallow: {
                to: {
                  element: {
                    type: 'entry',
                    captured: { operation: ['data-modeling', 'verification', 'apply'] },
                  },
                },
              },
              message:
                'Карта направлений: Инструмент (tools) не импортирует операции — команды вызываются процессами, найден импорт "{{to.element.captured.operation}}"',
            },
            // Карта направлений: операции не импортируют Инструмент.
            {
              from: {
                element: {
                  type: ['domain', 'application', 'infrastructure', 'cli', 'entry'],
                  captured: { operation: '!tools' },
                },
              },
              disallow: {
                to: {
                  element: {
                    type: 'entry',
                    captured: { operation: 'tools' },
                  },
                },
              },
              message:
                'Карта направлений: операция "{{from.element.captured.operation}}" не импортирует Инструмент (tools)',
            },
            // Карта направлений: операции не импортируют Версионирование.
            {
              from: {
                element: {
                  type: ['domain', 'application', 'infrastructure', 'cli', 'entry'],
                  captured: { operation: '!versioning' },
                },
              },
              disallow: {
                to: {
                  element: {
                    type: 'entry',
                    captured: { operation: 'versioning' },
                  },
                },
              },
              message:
                'Карта направлений: операция "{{from.element.captured.operation}}" не импортирует Версионирование (versioning)',
            },
            // Служебный код не импортирует корень и операции; обратное разрешено.
            {
              from: { element: { type: 'shared-code' } },
              disallow: {
                to: {
                  element: {
                    type: [
                      'domain',
                      'application',
                      'infrastructure',
                      'cli',
                      'entry',
                      'root-domain',
                      'root-application',
                      'root-infrastructure',
                      'root-entry',
                    ],
                  },
                },
              },
              message: 'Служебный код (shared) не импортирует корень и операции',
            },
            // Инверсия зависимостей: внутренние слои обоих уровней не знают внешних механизмов.
            {
              from: { element: { type: ['domain', 'application', 'root-domain', 'root-application'] } },
              disallow: { to: { module: { origin: ['external', 'core'] } } },
              message:
                '{{from.element.types}} ({{from.element.captured.operation}}) импортирует внешний модуль {{to.module.source}} — только инфраструктура и файл команды',
            },
          ],
        },
      ],
    },
  },
];
