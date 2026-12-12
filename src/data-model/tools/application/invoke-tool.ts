// Сценарий использования «Вызов инструмента» — одно действие execute
// [CLAR-008]: найти определение, разобрать аргументы по строгой схеме,
// проверить пути корнем forge — до запуска команды, — исполнить команду
// процессом или прочитать материал проекта. Согласие на сертификат
// действует только в процессе команды; превышение предела — отказ.

import { insideRoot } from '../domain/tool.ts';
import type {
  InvokeToolInput,
  InvokeToolOutput,
  ProjectFiles,
  ToolCommandRunner,
  ToolDefinitions,
} from './contracts.ts';

const PATH_RULE = 'путь обязан лежать внутри корня forge: без «..» и не абсолютный наружу';

export interface InvokeToolDeps {
  readonly definitions: ToolDefinitions;
  readonly runner: ToolCommandRunner;
  readonly projectFiles: ProjectFiles;
  readonly forgeRoot: string;
}

export class InvokeToolUseCase {
  private readonly deps: InvokeToolDeps;

  constructor(deps: InvokeToolDeps) {
    this.deps = deps;
  }

  async execute(input: InvokeToolInput): Promise<InvokeToolOutput> {
    const definition = this.deps.definitions.find(input.name);
    if (definition === undefined) {
      return {
        status: 'refused',
        reason: `инструмент неизвестен: ${input.name}`,
      };
    }

    const call = definition.parseArguments(input.args);
    if (call.kind === 'invalid') {
      return { status: 'refused', reason: `инструмент ${input.name}: ${call.reason}` };
    }

    if (call.kind === 'read-draft' || call.kind === 'read-apply-data') {
      if (!insideRoot(call.project, this.deps.forgeRoot)) {
        return { status: 'refused', reason: `инструмент ${input.name}: project: ${PATH_RULE} (получено: ${call.project})` };
      }
      const files =
        call.kind === 'read-draft'
          ? await this.deps.projectFiles.readDraft(call.project)
          : await this.deps.projectFiles.readApplyData(call.project);
      return { status: 'files', files };
    }

    for (const path of call.paths) {
      if (!insideRoot(path, this.deps.forgeRoot)) {
        return { status: 'refused', reason: `инструмент ${input.name}: ${PATH_RULE} (получено: ${path})` };
      }
    }

    // Согласие на сертификат — только в процессе команды, не в окружении сервера.
    const envAdditions: NodeJS.ProcessEnv = call.insecureTls
      ? { NODE_TLS_REJECT_UNAUTHORIZED: '0' }
      : {};
    const outcome = await this.deps.runner.run(call.command, envAdditions);
    if (outcome.kind === 'refused') {
      return { status: 'refused', reason: `инструмент ${input.name}: ${outcome.reason}` };
    }
    return { status: 'command', result: outcome.result };
  }
}
