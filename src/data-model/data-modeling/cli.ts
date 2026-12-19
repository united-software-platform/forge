// Команда «Формирование модели» (D8): node src/data-model/data-modeling/cli.ts
// [<каталог>] <команда> [аргументы]; каталог моделируемого проекта — первый
// позиционный аргумент вне перечня команд, по умолчанию текущий. Разбор —
// встроенным util.parseArgs, строгий. Коды возврата: 0 — выполнено,
// 1 — отказ, 2 — не смог начать: аргументы не разобраны или ошибка окружения.

import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { EnvironmentError } from '../shared/index.ts';
import {
  AddAttributeUseCase,
  AddEntityUseCase,
  AddEnumUseCase,
  AddEnumValueUseCase,
  CheckModelUseCase,
  InitModelUseCase,
} from './application/edit-draft.ts';
import type { CommandOutput } from './application/contracts.ts';
import { DraftValidatorAdapter } from './infrastructure/draft-validator.ts';
import { FileModelDraftWriter } from './infrastructure/file-draft-writer.ts';
import { FsProjectStateReader } from './infrastructure/project-state-reader.ts';
import { StdoutReporter } from './infrastructure/stdout-reporter.ts';

const COMMANDS = new Set(['init', 'add-entity', 'add-attribute', 'add-enum', 'add-enum-value', 'check']);

function failUsage(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const argv = process.argv.slice(2);

// Первый позиционный аргумент вне перечня команд — каталог проекта.
let projectDirArg: string | undefined;
let command: string | undefined;
let commandArgs: string[];
if (argv[0] !== undefined && !COMMANDS.has(argv[0])) {
  projectDirArg = argv[0];
  command = argv[1];
  commandArgs = argv.slice(2);
} else {
  command = argv[0];
  commandArgs = argv.slice(1);
}

if (command === undefined || !COMMANDS.has(command)) {
  failUsage(`команда не задана или неизвестна: ${command ?? '<нет>'} (допустимы: ${[...COMMANDS].join(', ')})`);
}

const projectDir = resolve(projectDirArg ?? '.');
const validator = new DraftValidatorAdapter(projectDir);
const writer = new FileModelDraftWriter(projectDir);
const stateReader = new FsProjectStateReader(projectDir);
const reporter = new StdoutReporter();
const deps = { validator, writer };

function positionalCount(name: string): number {
  switch (name) {
    case 'init':
      return 0; // пространство имён — из записи рабочего каталога
    case 'add-entity':
      return 1;
    case 'add-attribute':
    case 'add-enum-value':
      return 2;
    case 'add-enum':
      return -1; // одно и больше
    default:
      return 0; // check
  }
}

let args: ReturnType<typeof parseArgs>;
try {
  args = parseArgs({
    args: commandArgs,
    options:
      command === 'add-attribute' ? { optional: { type: 'boolean' } } : {},
    allowPositionals: true,
    strict: true,
  });
} catch (error) {
  failUsage(`аргументы команды не разобраны: ${error instanceof Error ? error.message : String(error)}`);
}

const wanted = positionalCount(command);
if (wanted === 0 && args.positionals.length > 0) {
  failUsage(`команда ${command} не принимает позиционных аргументов, получено: ${args.positionals.join(' ')}`);
}
if (wanted === 1 && args.positionals.length !== 1) {
  failUsage(`команда ${command} принимает ровно один аргумент, получено: ${args.positionals.length}`);
}
if (wanted === 2 && args.positionals.length !== 2) {
  failUsage(`команда ${command} принимает ровно два аргумента, получено: ${args.positionals.length}`);
}
if (wanted === -1 && args.positionals.length < 2) {
  // Сценарий «Без значений»: add-enum без значений — код 2.
  failUsage('команда add-enum принимает имя перечисления и хотя бы одно значение');
}

try {
  let output: CommandOutput;
  switch (command) {
    case 'init':
      output = await new InitModelUseCase({ stateReader, validator, writer }).execute();
      break;
    case 'add-entity':
      output = await new AddEntityUseCase({ ...deps, stateReader }).execute({ entityName: args.positionals[0] });
      break;
    case 'add-attribute': {
      const [entityName, designation] = args.positionals;
      const separator = designation.indexOf(':');
      if (separator <= 0 || separator === designation.length - 1) {
        failUsage(`аргумент Атрибута должен иметь вид <имя>:<тип>, получено: ${designation}`);
      }
      output = await new AddAttributeUseCase(deps).execute({
        entityName,
        attributeName: designation.slice(0, separator),
        typeDesignation: designation.slice(separator + 1),
        optional: args.values.optional === true,
      });
      break;
    }
    case 'add-enum':
      output = await new AddEnumUseCase({ ...deps, stateReader }).execute({
        enumName: args.positionals[0],
        values: args.positionals.slice(1),
      });
      break;
    case 'add-enum-value':
      output = await new AddEnumValueUseCase(deps).execute({
        enumName: args.positionals[0],
        valueName: args.positionals[1],
      });
      break;
    case 'check':
      output = await new CheckModelUseCase({ validator }).execute({});
      break;
    default:
      throw new Error(`неизвестная команда: ${command}`);
  }

  await reporter.report(output);

  if (output.status === 'refused') {
    process.exit(1);
  }
  process.exit(0);
} catch (error) {
  if (error instanceof EnvironmentError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
  throw error;
}
