// Задача 5.3: контракт сеанса, разбор команды Agent CLI и временный файл
// провайдеров — аргументы возвращаются из контракта дословно, токена
// в контракте нет, файл создан с правами 0600, отсутствие переменной —
// ошибка с её именем.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkOrder } from '../../../src/data-model/work-orders/domain/work-order.ts';
import {
  sessionContract,
  sessionLaunchArguments,
  sessionModelConfig,
  writeProviderFile,
  zcodeCommandParts,
  ZCODE_COMMAND_VARIABLE,
  WORK_ORDER_MODEL_VARIABLE,
  SessionEnvironmentError,
  normalizeBaseUrl,
} from '../../../src/data-model/work-orders/infrastructure/zcode/session.ts';

const order = WorkOrder.create('wo-7', 'Модель заказов «Альфа»', {
  project: '.tmp/probe-project',
  package: 'forge.probe',
  database: 'forge_verification_probe',
  index_prefix: 'forge_verification_probe_',
  max_attempts: 5,
  insecure_tls: true,
});

test('контракт: аргументы процесса возвращаются из него дословно', () => {
  const contract = sessionContract(order.toRecord());
  const match = /\{\n  "intent":[\s\S]*?\n\}/.exec(contract);
  assert.ok(match !== null, 'в контракте есть блок аргументов JSON');
  const parsed = JSON.parse(match[0]) as Record<string, unknown>;
  assert.deepEqual(parsed, {
    intent: 'Модель заказов «Альфа»',
    project: '.tmp/probe-project',
    package: 'forge.probe',
    database: 'forge_verification_probe',
    index_prefix: 'forge_verification_probe_',
    max_attempts: 5,
    insecure_tls: true,
  });
  assert.match(contract, /СОХРАНЁННЫЙ процесс `model-change`/);
  assert.match(contract, /decision await wo-7 <идентификатор-вопроса>/);
  assert.match(contract, /ДОСЛОВНО инструментом ResolveWorkflowQuestion/);
  assert.match(contract, /conclusion/);
});

test('контракт: токена и секретов в тексте нет', () => {
  const contract = sessionContract(order.toRecord());
  assert.equal(contract.includes('probe-token-xyz'), false);
  assert.equal(contract.includes('ZAI_AUTH_TOKEN'), false);
});

test('запуск: аргументы headless-сеанса и команда из окружения', () => {
  const args = sessionLaunchArguments(order.toRecord(), '/forge-root');
  assert.ok(args.includes('--mode'));
  assert.equal(args[args.indexOf('--mode') + 1], 'yolo');
  assert.ok(args.includes('--output-format'));
  assert.equal(args[args.indexOf('--output-format') + 1], 'stream-json');
  assert.ok(args.includes('--workflow-mode'));
  assert.equal(args[args.indexOf('--workflow-mode') + 1], 'onDemand');
  assert.equal(args[args.indexOf('--cwd') + 1], '/forge-root');
  assert.equal(args[args.indexOf('--prompt') + 1], sessionContract(order.toRecord()));

  assert.deepEqual(zcodeCommandParts({}), ['zcode']);
  assert.deepEqual(zcodeCommandParts({ [ZCODE_COMMAND_VARIABLE]: '  node   /opt/ZCode/resources/glm/zcode.cjs ' }), [
    'node',
    '/opt/ZCode/resources/glm/zcode.cjs',
  ]);
});

test('модель: WORK_ORDER_MODEL с отступлением к ZAI_MODEL_GLM_5_3, адрес дополняется схемой', () => {
  const config = sessionModelConfig({
    ZAI_BASE_URL: '127.0.0.1:8080',
    ZAI_AUTH_TOKEN: 'probe-token-xyz',
    [WORK_ORDER_MODEL_VARIABLE]: 'zai/glm-5.4',
  });
  assert.equal(config.baseUrl, 'http://127.0.0.1:8080');
  assert.equal(config.modelId, 'zai/glm-5.4');

  const fallback = sessionModelConfig({
    ZAI_BASE_URL: 'https://api.example.test',
    ZAI_AUTH_TOKEN: 't',
    ZAI_MODEL_GLM_5_3: 'zai/glm-5.3',
  });
  assert.equal(fallback.modelId, 'zai/glm-5.3');
  assert.equal(normalizeBaseUrl('https://x.test'), 'https://x.test');
});

test('модель: отсутствие переменной — ошибка с её именем', () => {
  assert.throws(() => sessionModelConfig({ ZAI_AUTH_TOKEN: 't', ZAI_MODEL_GLM_5_3: 'm' }), /ZAI_BASE_URL/);
  assert.throws(() => sessionModelConfig({ ZAI_BASE_URL: 'http://x', ZAI_MODEL_GLM_5_3: 'm' }), /ZAI_AUTH_TOKEN/);
  assert.throws(
    () => sessionModelConfig({ ZAI_BASE_URL: 'http://x', ZAI_AUTH_TOKEN: 't' }),
    (error: unknown) => error instanceof SessionEnvironmentError && /ZAI_MODEL_GLM_5_3/.test(error.message),
  );
});

test('файл провайдеров: создаётся с правами 0600 и содержит конфигурацию', async () => {
  const providerDir = await mkdtemp(join(tmpdir(), 'forge-provider-test-'));
  const provider = await writeProviderFile(
    {
      ZAI_BASE_URL: 'api.example.test/v1',
      ZAI_AUTH_TOKEN: 'probe-token-xyz',
      [WORK_ORDER_MODEL_VARIABLE]: 'zai/glm-5.3',
    },
    providerDir,
  );
  try {
    const info = await stat(provider.path);
    assert.equal(info.mode & 0o777, 0o600);
    const config = JSON.parse(await readFile(provider.path, 'utf8'));
    const rule = config.config.providerConfigRules.providerRules[0];
    assert.equal(rule.config.api.baseUrl, 'http://api.example.test/v1');
    assert.equal(rule.config.api.type, 'anthropic-messages');
    assert.equal(rule.config.access.apiKey, 'probe-token-xyz');
    assert.deepEqual(rule.config.personalModelIds, ['zai/glm-5.3']);
    assert.equal(config.config.defaultModelSelection.modelId, 'zai/glm-5.3');
  } finally {
    await provider.cleanup();
  }
});
