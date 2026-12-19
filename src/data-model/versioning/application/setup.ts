// Сценарий «Подготовить бакет»: создать бакет, если его нет; поставить
// правило lifecycle — тег forge-kind=draft, семь дней, — черновики
// исчезают без отслеживания состояния; записать упаковку текущего forge
// под суммой описания kit.json, последним — kit/current.json. Повторный
// запуск ничего не меняет: бакет есть, правило стоит, та же сумма — без
// записи файлов.

import type { BucketSetup, PackagingSource, PackagingWriter } from './contracts.ts';

export type SetupOutput = { readonly status: 'created' | 'exists' };

export interface SetupDeps {
  readonly bucketSetup: BucketSetup;
  readonly packaging: PackagingSource;
  readonly packagingWriter: PackagingWriter;
}

export class SetupUseCase {
  private readonly deps: SetupDeps;

  constructor(deps: SetupDeps) {
    this.deps = deps;
  }

  async execute(): Promise<SetupOutput> {
    const status = await this.deps.bucketSetup.ensure();
    await this.deps.bucketSetup.ensureLifecycle();
    await this.deps.packagingWriter.write(await this.deps.packaging.read());
    return { status };
  }
}
