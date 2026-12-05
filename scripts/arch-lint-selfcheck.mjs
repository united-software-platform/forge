// Самопроверка правил проверки границ: на песочнице с заведомо внесёнными
// нарушениями — по одному на правило — ESLint запускается тем же конфигом
// как процесс и обязан найти каждое. Пример без нарушения своего правила
// завершает сценарий ошибкой с именем правила. Песочница живёт в git-ignored
// .tmp/ и пересоздаётся с нуля: проект не изменяется.

import { spawn } from 'node:child_process';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const forgeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = join(forgeRoot, '.tmp', 'arch-lint-selfcheck');

const STUB = '// Цель примера нарушения: файл существует, чтобы импорт разрешился.\n';

/** Пример нарушения: файл песочницы, содержимое и признак найденного правила. */
const EXAMPLES = [
  {
    rule: 'Домен не зависит от Приложения',
    file: 'src/apply/domain/example-domain-app.ts',
    content: "import type { X } from '../application/contracts.ts';\n",
    expect: 'Домен (apply) импортирует слой',
  },
  {
    rule: 'Домен не зависит от Инфраструктуры',
    file: 'src/apply/domain/example-domain-infra.ts',
    content: "import { x } from '../infrastructure/stub.ts';\n",
    expect: 'Домен (apply) импортирует слой',
  },
  {
    rule: 'Приложение не зависит от Инфраструктуры',
    file: 'src/apply/application/example-app-infra.ts',
    content: "import { x } from '../infrastructure/stub.ts';\n",
    expect: 'Приложение (apply) импортирует инфраструктуру',
  },
  {
    rule: 'Файл команды зависит от Домена только через Приложение',
    file: 'src/data-modeling/cli.ts',
    content: "import { x } from './domain/stub.ts';\n",
    expect: 'Файл команды (data-modeling) импортирует домен напрямую',
  },
  {
    rule: 'Чужой контекст импортируется только через публичный вход',
    file: 'src/verification/application/example-foreign.ts',
    content: "import { x } from '../../apply/domain/postgresql.ts';\n",
    expect: 'Чужой контекст: "verification" импортирует внутренности "apply"',
  },
  {
    rule: 'Карта: контекст Модели данных ни от кого не зависит',
    file: 'src/data-model/application/example-map-owner.ts',
    content: "import { x } from '../../apply/index.ts';\n",
    expect: 'Карта направлений: контекст Модели данных (data-model) не зависит',
  },
  {
    rule: 'Карта: Накат зависит только от Модели данных',
    file: 'src/apply/application/example-map-apply.ts',
    content: "import { x } from '../../verification/index.ts';\n",
    expect: 'Карта направлений: Накат (apply) зависит только',
  },
  {
    rule: 'Карта: Сверка не зависит от Моделирования данных',
    file: 'src/verification/application/example-map-verification.ts',
    content: "import { x } from '../../data-modeling/index.ts';\n",
    expect: 'Карта направлений: Сверка (verification) не зависит от Моделирования',
  },
  {
    rule: 'Карта: Моделирование данных не зависит от Наката',
    file: 'src/data-modeling/application/example-map-modeling.ts',
    content: "import { x } from '../../apply/index.ts';\n",
    expect: 'Карта направлений: Моделирование данных (data-modeling) не зависит от Наката',
  },
  {
    rule: 'Служебный код не зависит от контекстов',
    file: 'src/shared/example-shared.ts',
    content: "import { x } from '../apply/index.ts';\n",
    expect: 'Служебный код (shared) не импортирует контексты',
  },
  {
    rule: 'Домен не зависит от внешних механизмов (внешний пакет)',
    file: 'src/apply/domain/example-external.ts',
    content: "import pg from 'pg';\n",
    expect: 'импортирует внешний модуль pg',
  },
  {
    rule: 'Приложение не зависит от внешних механизмов (встроенный модуль)',
    file: 'src/apply/application/example-core.ts',
    content: "import { join } from 'node:path';\n",
    expect: 'импортирует внешний модуль node:path',
  },
  {
    rule: 'Каждый файл относится к известному месту',
    file: 'src/apply/example-loose.ts',
    content: STUB,
    ruleId: 'boundaries/no-unknown-files',
  },
  {
    rule: 'Внешний пакет объявлен в манифесте зависимостей',
    file: 'src/apply/infrastructure/example-unknown-dep.ts',
    content: "import * as acorn from 'acorn';\n",
    ruleId: 'boundaries/external',
    expect: 'acorn',
  },
];

/** Заглушки-цели импортов примеров: пустые файлы в известных местах. */
const STUBS = [
  'src/apply/application/contracts.ts',
  'src/apply/infrastructure/stub.ts',
  'src/apply/domain/postgresql.ts',
  'src/apply/domain/stub.ts',
  'src/data-modeling/domain/stub.ts',
  'src/apply/index.ts',
  'src/verification/index.ts',
  'src/data-model/index.ts',
  'src/data-modeling/index.ts',
];

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function main() {
  await rm(sandbox, { recursive: true, force: true });
  await mkdir(sandbox, { recursive: true });

  // Тот же конфиг, тот же манифест, тот же tsconfig — копией в песочницу.
  for (const file of ['eslint.config.js', 'package.json', 'tsconfig.json']) {
    await cp(join(forgeRoot, file), join(sandbox, file));
  }

  const files = new Map();
  for (const stub of STUBS) {
    files.set(stub, STUB);
  }
  for (const example of EXAMPLES) {
    files.set(example.file, example.content);
  }
  for (const [path, content] of files) {
    await mkdir(dirname(join(sandbox, path)), { recursive: true });
    await writeFile(join(sandbox, path), content, 'utf8');
  }

  // ESLint — процесс в каталоге песочницы: классификация и резолвер
  // работают по копиям, проект не читается дальше корня песочницы.
  const eslintBin = join(forgeRoot, 'node_modules', '.bin', 'eslint');
  const run = await new Promise((resolveRun) => {
    const child = spawn(eslintBin, ['src', '--format', 'json'], {
      cwd: sandbox,
      env: process.env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', (error) => fail(`не удалось запустить eslint: ${error.message}`));
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }));
  });
  if (run.code !== 0 && run.code !== 1) {
    fail(`eslint в песочнице упал с кодом ${run.code}: ${run.stderr.trim()}`);
  }

  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    fail(`вывод eslint в песочнице не разобран: ${run.stdout.slice(0, 500)}`);
  }
  const messagesByFile = new Map();
  for (const result of report) {
    const relative = result.filePath.slice(sandbox.length + 1);
    messagesByFile.set(relative, result.messages);
  }

  const missed = [];
  for (const example of EXAMPLES) {
    const messages = messagesByFile.get(example.file) ?? [];
    const found = messages.some((message) => {
      if (example.ruleId !== undefined) {
        if (message.ruleId !== example.ruleId) {
          return false;
        }
        if (example.expect === undefined) {
          return true;
        }
      }
      return message.message.includes(example.expect);
    });
    if (!found) {
      missed.push(example.rule);
    }
  }

  if (missed.length > 0) {
    fail(
      `правила проверки границ не найдены на внесённых нарушениях:\n${missed
        .map((rule) => `  — ${rule}`)
        .join('\n')}`,
    );
  }

  console.log(`Самопроверка правил: ${EXAMPLES.length} правил найдены на внесённых нарушениях.`);
}

await main();
