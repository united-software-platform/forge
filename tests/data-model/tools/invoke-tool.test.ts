// Задача 1.3: сценарий вызова инструмента на подставных портах — каждый
// исход отдельным тестом: неизвестный инструмент, аргументы вне схемы,
// путь вне корня, чтение материала, согласие на сертификат только в процессе
// команды, превышение предела исполнителя.

import test from 'node:test';
import assert from 'node:assert/strict';
import { InvokeToolUseCase } from '../../../src/data-model/tools/application/invoke-tool.ts';
import { ToolResult } from '../../../src/data-model/tools/domain/tool.ts';
import type {
  InvokeToolOutput,
  ProjectFile,
  ProjectFiles,
  ToolCall,
  ToolCommand,
  ToolCommandRunner,
  ToolDefinition,
  ToolDefinitions,
  ToolRunOutcome,
} from '../../../src/data-model/tools/application/contracts.ts';

const FORGE_ROOT = '/work/forge';

class MemoryDefinitions implements ToolDefinitions {
  readonly definitions: ToolDefinition[] = [];

  list(): readonly ToolDefinition[] {
    return this.definitions;
  }

  find(name: string): ToolDefinition | undefined {
    return this.definitions.find((definition) => definition.name === name);
  }

  add(name: string, parse: (args: unknown) => ToolCall): void {
    this.definitions.push({
      name: name as ToolDefinition['name'],
      title: name,
      description: name,
      parseArguments: parse,
    });
  }
}

class MemoryRunner implements ToolCommandRunner {
  readonly runs: { command: ToolCommand; env: NodeJS.ProcessEnv }[] = [];
  outcome: ToolRunOutcome = {
    kind: 'completed',
    result: new ToolResult({ command: 'node cli.ts ping', exitCode: 0, stdout: 'ок', stderr: '' }),
  };

  async run(command: ToolCommand, env: NodeJS.ProcessEnv): Promise<ToolRunOutcome> {
    this.runs.push({ command, env });
    return this.outcome;
  }
}

class MemoryProjectFiles implements ProjectFiles {
  readonly reads: string[] = [];
  draft: readonly ProjectFile[] = [];
  applyData: readonly ProjectFile[] = [];

  async readDraft(project: string): Promise<readonly ProjectFile[]> {
    this.reads.push(`draft:${project}`);
    return this.draft;
  }

  async readApplyData(project: string): Promise<readonly ProjectFile[]> {
    this.reads.push(`apply-data:${project}`);
    return this.applyData;
  }
}

function setup(): {
  definitions: MemoryDefinitions;
  runner: MemoryRunner;
  files: MemoryProjectFiles;
  invoke: InvokeToolUseCase;
} {
  const definitions = new MemoryDefinitions();
  const runner = new MemoryRunner();
  const files = new MemoryProjectFiles();
  const invoke = new InvokeToolUseCase({ definitions, runner, projectFiles: files, forgeRoot: FORGE_ROOT });
  return { definitions, runner, files, invoke };
}

test('неизвестный инструмент — отказ, команда не выполняется', async () => {
  const { runner, invoke } = setup();
  const output = await invoke.execute({ name: 'create_work_order', args: {} });
  assert.deepEqual(output, { status: 'refused', reason: 'инструмент неизвестен: create_work_order' });
  assert.deepEqual(runner.runs, []);
});

test('аргументы вне схемы — отказ с именем инструмента', async () => {
  const { definitions, runner, invoke } = setup();
  definitions.add('model_check', () => ({ kind: 'invalid', reason: 'project: Unrecognized key "extra"' }));
  const output = await invoke.execute({ name: 'model_check', args: { extra: 1 } });
  assert.equal(output.status, 'refused');
  if (output.status === 'refused') {
    assert.match(output.reason, /model_check/);
    assert.match(output.reason, /project/);
  }
  assert.deepEqual(runner.runs, []);
});

test('путь project вне корня — отказ до запуска команды', async () => {
  const { definitions, runner, invoke } = setup();
  definitions.add('model_check', (args) => {
    const { project } = args as { project: string };
    return {
      kind: 'command',
      command: { script: 'cli.ts', args: [project, 'check'], timeoutMs: 120_000 },
      insecureTls: false,
      paths: [project],
    };
  });
  const output = await invoke.execute({ name: 'model_check', args: { project: '../别的' } });
  assert.equal(output.status, 'refused');
  assert.deepEqual(runner.runs, [], 'команда не выполняется');
});

test('путь dest вне корня — отказ, команда не выполняется', async () => {
  const { definitions, runner, invoke } = setup();
  definitions.add('model_apply_data_export', (args) => {
    const { project, dest } = args as { project: string; dest: string };
    return {
      kind: 'command',
      command: { script: 'cli.ts', args: [project, 'export', '--dest', dest], timeoutMs: 120_000 },
      insecureTls: false,
      paths: [project, dest],
    };
  });
  const output = await invoke.execute({
    name: 'model_apply_data_export',
    args: { project: 'models/kwork', dest: '/tmp/kit' },
  });
  assert.equal(output.status, 'refused');
  assert.deepEqual(runner.runs, []);
});

test('команда выполнена — результат исполнителя', async () => {
  const { definitions, runner, invoke } = setup();
  definitions.add('model_check', (args) => {
    const { project } = args as { project: string };
    return {
      kind: 'command',
      command: { script: 'cli.ts', args: [project, 'check'], timeoutMs: 120_000 },
      insecureTls: false,
      paths: [project],
    };
  });
  const output = await invoke.execute({ name: 'model_check', args: { project: 'models/kwork' } });
  assert.deepEqual(output, {
    status: 'command',
    result: runner.outcome.kind === 'completed' ? runner.outcome.result : undefined,
  });
});

test('insecure_tls добавляет переменную только в процесс команды', async () => {
  const { definitions, runner, invoke } = setup();
  const command = (args: unknown): ToolCall => ({
    kind: 'command',
    command: { script: 'cli.ts', args: ['ping'], timeoutMs: 120_000 },
    insecureTls: (args as { insecure_tls?: boolean }).insecure_tls === true,
    paths: [],
  });
  definitions.add('verification_database_ping', command);

  await invoke.execute({ name: 'verification_database_ping', args: { insecure_tls: true } });
  await invoke.execute({ name: 'verification_database_ping', args: {} });

  assert.deepEqual(runner.runs[0].env, { NODE_TLS_REJECT_UNAUTHORIZED: '0' });
  assert.deepEqual(runner.runs[1].env, {});
  assert.equal('NODE_TLS_REJECT_UNAUTHORIZED' in process.env, false, 'в окружении сервера переменной нет');
});

test('инструменты чтения отвечают файлами порта', async () => {
  const { definitions, files, invoke } = setup();
  definitions.add('read_draft', (args) => ({ kind: 'read-draft', project: (args as { project: string }).project }));
  definitions.add('read_apply_data', (args) => ({ kind: 'read-apply-data', project: (args as { project: string }).project }));
  files.draft = [{ path: 'proto/model.proto', size: 3, sha256: 'a'.repeat(64), content: 'syntax' }];

  const draft = await invoke.execute({ name: 'read_draft', args: { project: 'models/kwork' } });
  assert.deepEqual(draft, { status: 'files', files: files.draft });

  const applyData = await invoke.execute({ name: 'read_apply_data', args: { project: 'models/kwork' } });
  assert.deepEqual(applyData, { status: 'files', files: [] });
  assert.deepEqual(files.reads, ['draft:models/kwork', 'apply-data:models/kwork']);
});

test('чтение с путём вне корня — отказ', async () => {
  const { definitions, files, invoke } = setup();
  definitions.add('read_draft', (args) => ({ kind: 'read-draft', project: (args as { project: string }).project }));
  const output = await invoke.execute({ name: 'read_draft', args: { project: '../../etc' } });
  assert.equal(output.status, 'refused');
  assert.deepEqual(files.reads, []);
});

test('отказ исполнителя — отказ с именем инструмента и причиной', async () => {
  const { definitions, runner, invoke } = setup();
  runner.outcome = { kind: 'refused', reason: 'команда превысила предел ожидания 120 с' };
  definitions.add('model_check', (args) => ({
    kind: 'command',
    command: { script: 'cli.ts', args: [(args as { project: string }).project, 'check'], timeoutMs: 120_000 },
    insecureTls: false,
    paths: [(args as { project: string }).project],
  }));
  const output: InvokeToolOutput = await invoke.execute({ name: 'model_check', args: { project: 'models/kwork' } });
  assert.deepEqual(output, {
    status: 'refused',
    reason: 'инструмент model_check: команда превысила предел ожидания 120 с',
  });
});

// Задача 6.1: путь base_kit вне корня — отказ, команда не выполняется.

test('путь base_kit вне корня — отказ до запуска команды', async () => {
  const { definitions, runner, invoke } = setup();
  definitions.add('model_apply_data_output', (args) => {
    const { project, base_kit } = args as { project: string; base_kit?: string };
    return {
      kind: 'command',
      command: {
        script: 'cli.ts',
        args: base_kit === undefined ? [project] : [project, '--base-kit', base_kit],
        timeoutMs: 120_000,
      },
      insecureTls: false,
      paths: base_kit === undefined ? [project] : [project, base_kit],
    };
  });
  const output = await invoke.execute({
    name: 'model_apply_data_output',
    args: { project: 'models/kwork', base_kit: '/tmp/base-kit' },
  });
  assert.equal(output.status, 'refused');
  assert.deepEqual(runner.runs, [], 'команда не выполняется');
});
