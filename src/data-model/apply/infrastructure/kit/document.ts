// Документ комплекта — форма для передачи по потоку: каждый файл с путём
// относительно комплекта, размером и контрольной суммой SHA-256. Текстовый
// файл несёт содержимое, двоичный — те же байты в Base64; признак — строгое
// декодирование UTF-8: декодируется без ошибки — текст. Байты восстанавливаются
// точно в обоих случаях.

import { createHash } from 'node:crypto';
import type { KitDocument, KitDocumentFile, KitFile } from '../../application/contracts.ts';

const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

export function kitDocument(files: readonly KitFile[]): KitDocument {
  return { files: files.map(describe) };
}

function describe(file: KitFile): KitDocumentFile {
  const base = { path: file.path, size: file.bytes.length, sha256: createHash('sha256').update(file.bytes).digest('hex') };
  const text = decodeText(file.bytes);
  return text === undefined
    ? { ...base, contentBase64: Buffer.from(file.bytes).toString('base64') }
    : { ...base, content: text };
}

function decodeText(bytes: Uint8Array): string | undefined {
  try {
    return TEXT_DECODER.decode(bytes);
  } catch {
    return undefined;
  }
}
