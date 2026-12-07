// Доказательство «рабочая» (D12): выведенные данные наката учебного проекта
// применяются к пустым PostgreSQL и OpenSearch — службам окружения, — прогон
// убирает за собой созданное, повторный вывод совпадает с первым побайтно.
// Недоступная служба — ошибка с именем службы, без пропусков.
// Накат и уборка — общий модуль tests/support/apply-training-project.ts.

import {
  applyTrainingProject,
  requireSecrets,
  runOutputTool,
  trainingProjectDir,
} from '../../support/apply-training-project.ts';

const DATABASE_NAME = 'forge_apply_data_check_lb';
const INDEX_PREFIX = 'forge_apply_data_check_';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(): Promise<void> {
  requireSecrets();

  // 1. Первый вывод и повторный: те же файлы байт в байт.
  const firstFiles = await runOutputTool(trainingProjectDir);
  const secondFiles = await runOutputTool(trainingProjectDir);
  for (const [path, content] of firstFiles) {
    if (secondFiles.get(path) !== content) {
      fail(`Повторный вывод отличается: ${path}`);
    }
  }

  // 2. Накат к пустым службам и уборка созданного.
  const applied = await applyTrainingProject({
    databaseName: DATABASE_NAME,
    indexPrefix: INDEX_PREFIX,
  });
  await applied.cleanup();

  console.log('Проверка «рабочая» пройдена: миграция и схемы применены, созданное удалено.');
}

await main();
