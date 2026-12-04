// Чтение состояния проекта для init: есть ли buf.yaml, каталог proto/
// и forge.yaml в корне моделируемого проекта (D9).

import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectState, ProjectStateReader } from '../application/contracts.ts';

export class FsProjectStateReader implements ProjectStateReader {
  private readonly projectDir: string;

  constructor(projectDir: string) {
    this.projectDir = projectDir;
  }

  async read(): Promise<ProjectState> {
    const protoDir = join(this.projectDir, 'proto');
    return {
      hasBufYaml: existsSync(join(this.projectDir, 'buf.yaml')),
      hasProtoDir: existsSync(protoDir) && statSync(protoDir).isDirectory(),
      hasForgeYaml: existsSync(join(this.projectDir, 'forge.yaml')),
    };
  }
}
