// Чтение forge.yaml моделируемого проекта: строгий разбор конфигурации целей.
// Неизвестный ключ или цель — Нарушение; координат подключения в файле нет (D4).

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isMap, isScalar, parseDocument, type Pair } from 'yaml';
import type { ConfigReadResult, ConfigReader, TargetConfiguration } from '../application/contracts.ts';
import type { Violation } from '../domain/violation.ts';

const CONFIG_FILE = 'forge.yaml';

const POSTGRESQL_KEYS = new Set(['schema']);
const OPENSEARCH_KEYS = new Set(['index_prefix']);

export class ForgeConfigReader implements ConfigReader {
  private readonly projectDir: string;

  constructor(projectDir: string) {
    this.projectDir = projectDir;
  }

  async read(): Promise<ConfigReadResult> {
    let raw: string;
    try {
      raw = await readFile(join(this.projectDir, CONFIG_FILE), 'utf8');
    } catch {
      return {
        violations: [
          {
            file: CONFIG_FILE,
            line: 0,
            message: 'файл конфигурации целей не найден или не читается',
          },
        ],
      };
    }

    const doc = parseDocument(raw);
    if (doc.errors.length > 0 || doc.warnings.length > 0) {
      const violations = [...doc.errors, ...doc.warnings].map((issue) => ({
        file: CONFIG_FILE,
        line: issue.linePos?.[0]?.line ?? 0,
        message: `не удалось разобрать ${CONFIG_FILE}: ${issue.message}`,
      }));
      return { violations };
    }

    const violations: Violation[] = [];
    const config: {
      postgresql?: { schema: string };
      opensearch?: { indexPrefix: string };
    } = {};

    const root = doc.contents;
    if (!isMap(root)) {
      return {
        violations: [
          {
            file: CONFIG_FILE,
            line: 1,
            message: `корень ${CONFIG_FILE} должен быть отображением с ключом targets`,
          },
        ],
      };
    }

    for (const pair of root.items) {
      const key = scalarValue(pair.key);
      if (key !== 'targets') {
        violations.push({
          file: CONFIG_FILE,
          line: lineOf(pair, raw),
          message: `неизвестный ключ конфигурации: ${key ?? '<не строка>'} (допустим только targets)`,
        });
        continue;
      }
      if (!isMap(pair.value)) {
        violations.push({
          file: CONFIG_FILE,
          line: lineOf(pair, raw),
          message: 'значение targets должно быть отображением целей',
        });
        continue;
      }

      for (const targetPair of pair.value.items) {
        const targetKey = scalarValue(targetPair.key);
        if (targetKey === 'postgresql') {
          config.postgresql = {
            schema: readScalarOption(
              targetPair,
              POSTGRESQL_KEYS,
              'schema',
              'public',
              raw,
              violations,
            ),
          };
        } else if (targetKey === 'opensearch') {
          config.opensearch = {
            indexPrefix: readScalarOption(
              targetPair,
              OPENSEARCH_KEYS,
              'index_prefix',
              '',
              raw,
              violations,
            ),
          };
        } else {
          violations.push({
            file: CONFIG_FILE,
            line: lineOf(targetPair, raw),
            message: `неизвестная цель: ${targetKey ?? '<не строка>'} (допустимы postgresql и opensearch)`,
          });
        }
      }
    }

    if (violations.length > 0) {
      return { violations };
    }
    return { config: config as TargetConfiguration, violations };
  }
}

function scalarValue(node: unknown): string | undefined {
  if (isScalar(node) && (typeof node.value === 'string' || typeof node.value === 'number')) {
    return String(node.value);
  }
  return undefined;
}

function lineOf(pair: Pair, raw: string): number {
  const key = pair.key as { range?: [number, number] } | null | undefined;
  const start = key?.range?.[0];
  if (start === undefined) return 1;
  return raw.slice(0, start).split('\n').length;
}

function readScalarOption(
  targetPair: Pair,
  allowedKeys: ReadonlySet<string>,
  wantedKey: string,
  fallback: string,
  raw: string,
  violations: Violation[],
): string {
  if (!isMap(targetPair.value)) {
    violations.push({
      file: CONFIG_FILE,
      line: lineOf(targetPair, raw),
      message: 'значение цели должно быть отображением параметров',
    });
    return fallback;
  }
  let result = fallback;
  let found = false;
  for (const paramPair of targetPair.value.items) {
    const key = scalarValue(paramPair.key);
    if (key === wantedKey) {
      const value = scalarValue(paramPair.value);
      if (value === undefined) {
        violations.push({
          file: CONFIG_FILE,
          line: lineOf(paramPair, raw),
          message: `параметр ${key} цели должен быть строкой`,
        });
      } else {
        result = value;
        found = true;
      }
    } else if (!allowedKeys.has(key ?? '')) {
      violations.push({
        file: CONFIG_FILE,
        line: lineOf(paramPair, raw),
        message: `неизвестный параметр цели: ${key ?? '<не строка>'} (допустим: ${[...allowedKeys].join(', ')})`,
      });
    }
  }
  return found ? result : fallback;
}
