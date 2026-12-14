// Координаты S3 и ключи доступа — из переменных окружения (ENV-005):
// адрес, бакет и регион — с умолчаниями в самой команде, ключи доступа —
// только переменными FORGE_S3_ACCESS_KEY и FORGE_S3_SECRET_KEY, без
// переменной команда не начинается и называет её. Умолчание адреса —
// http://127.0.0.1 с портом MINIO_PORT.

import { EnvironmentError } from '../../shared/index.ts';

/** Координаты и ключи доступа S3. */
export interface S3Environment {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKey: string;
  readonly secretKey: string;
}

export function readS3Environment(env: NodeJS.ProcessEnv): S3Environment {
  const minioPort = env.MINIO_PORT ?? '9000';
  return {
    endpoint: env.FORGE_S3_ENDPOINT ?? `http://127.0.0.1:${minioPort}`,
    bucket: env.FORGE_S3_BUCKET ?? 'forge',
    region: env.FORGE_S3_REGION ?? 'us-east-1',
    accessKey: requireSecret(env, 'FORGE_S3_ACCESS_KEY'),
    secretKey: requireSecret(env, 'FORGE_S3_SECRET_KEY'),
  };
}

function requireSecret(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new EnvironmentError(`${name} не задана: ключи доступа к S3 приходят переменной окружения, доступ выдаёт администратор`);
  }
  return value;
}
