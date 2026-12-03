// Ошибка окружения: buf не найден или buf build завершился ошибкой (код возврата 2).

export class EnvironmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvironmentError';
  }
}
