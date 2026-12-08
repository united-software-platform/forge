// Доказательство «рабочая» (D12): выведенные данные наката учебного проекта
// применяются к пустым PostgreSQL и OpenSearch — службам окружения; число строк
// databasechangelog равно числу файлов changeset, откат всех changeset удаляет
// созданное и накат повторяется (общий модуль), повторный вывод совпадает
// с первым с точностью до отметки времени. Прогон убирает за собой созданное.
// Недоступная служба — ошибка с именем службы, без пропусков.
// Накат, откат и уборка — общий модуль tests/support/apply-training-project.ts.

import pg from 'pg';
import {
  applyTrainingProject,
  changesetFilePaths,
  expectEqualUpToTimestamps,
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

/** Число строк databasechangelog — применённых changeset — в базе проверки. */
async function changelogRowCount(databaseName: string): Promise<number> {
  const client = new pg.Client({
    host: '127.0.0.1',
    port: Number(process.env.PG_PORT ?? 5432),
    user: 'postgres',
    password: process.env.POSTGRES_PASSWORD,
    database: databaseName,
  });
  await client.connect();
  try {
    const result = await client.query<{ rows: number }>('SELECT count(*)::int AS rows FROM databasechangelog');
    return result.rows[0].rows;
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  requireSecrets();

  // 1. Первый вывод и повторный: те же файлы с точностью до отметки времени.
  const firstFiles = await runOutputTool(trainingProjectDir);
  const secondFiles = await runOutputTool(trainingProjectDir);
  expectEqualUpToTimestamps(secondFiles, firstFiles, 'повторный вывод', 'первый вывод');

  // 2. Накат к пустым службам, откат всех changeset и повторный накат.
  const applied = await applyTrainingProject({
    databaseName: DATABASE_NAME,
    indexPrefix: INDEX_PREFIX,
  });

  // 3. Полнота подключения: строк databasechangelog столько же, сколько файлов changeset.
  try {
    const rows = await changelogRowCount(DATABASE_NAME);
    const changesets = changesetFilePaths(applied.files).length;
    if (rows !== changesets) {
      fail(`строк databasechangelog ${rows}, а файлов changeset ${changesets} — подключены не все`);
    }
  } finally {
    await applied.cleanup();
  }

  console.log(
    'Проверка «рабочая» пройдена: миграция и схемы применены, откат удалил созданное, ' +
      'накат повторён, повторный вывод совпал с точностью до отметки, созданное удалено.',
  );
}

await main();
