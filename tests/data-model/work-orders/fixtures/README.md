# Фикстуры переводчика вывода сеанса

Вырезки строк вывода headless-сеансов ZCode 0.18.4 из журналов проб 2026-12-10
(`.tmp/mcp-probe/p10-saved.out` — сохранённый процесс `model-change`):

- `run-progress.ndjson` — ход процесса: run-launched, phase-entered, log,
  report, escalation-raised, escalation-resolved и строка чужого запуска.
- `notifications.ndjson` — три уведомления головному LLM-агенту: эскалация,
  завершение фоновой команды и итоговый отчёт (`kind: terminal`).
- `terminal-not-completed.ndjson` — итог пробы: «не доведено».
- `terminal-accepted.ndjson`, `terminal-rejected.ndjson` — производные:
  итог пробы с подставленным заголовком «принято» и «отклонено».

Строка чужого запуска в `run-progress.ndjson` — производная: копия строки
run-launched с заменённым идентификатором запуска.
