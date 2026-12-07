// Публичный вход служебного каталога shared: механика команд — ошибка
// исполнения — и раннер buf. Контексты импортируют отсюда; сам shared
// контексты не импортирует.

export { EnvironmentError } from './environment-error.ts';
export { BufRunner } from './buf-runner.ts';
export type { BufDiagnostic, BufRun } from './buf-runner.ts';
