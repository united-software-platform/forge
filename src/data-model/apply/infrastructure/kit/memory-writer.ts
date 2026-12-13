// Писатель комплекта в память: собирает те же файлы и манифест, что
// писатель в каталог, и ничего не записывает — для формы документа.

import type { KitContents, KitFile, KitManifest, KitWriter } from '../../application/contracts.ts';
import { assembleKit } from './assembly.ts';

export class MemoryKitWriter implements KitWriter {
  private written: readonly KitFile[] = [];

  /** Файлы собранного комплекта в порядке записи; до записи — пустой перечень. */
  get files(): readonly KitFile[] {
    return this.written;
  }

  async write(contents: KitContents): Promise<KitManifest> {
    const assembled = assembleKit(contents);
    this.written = assembled.files;
    return assembled.manifest;
  }
}
