# Фикстуры переводчика вывода сеанса

Вырезки строк вывода headless-сеансов ZCode 0.18.4 из журналов реальных
запусков:

- из пробы 2026-12-10 (`.tmp/mcp-probe/p10-saved.out` — сохранённый процесс
  `model-change`):
  - `run-progress.ndjson` — ход процесса: run-launched, phase-entered, log,
    report, escalation-raised, escalation-resolved и строка чужого запуска.
  - `notifications.ndjson` — три уведомления головному LLM-агенту: эскалация,
    завершение фоновой команды и итоговый отчёт (`kind: terminal`).
  - `terminal-not-completed.ndjson` — итог пробы: «не доведено».
  - `terminal-accepted.ndjson`, `terminal-rejected.ndjson` — производные:
    итог пробы с подставленным заголовком «принято» и «отклонено».
- из нарядов 2026-12-11 (задача 2.1 `work-order-remote-parity`):
  - `run-nodes.ndjson` — `.work-orders/wo-2d005ec7d973/runs/1/stream.ndjson`
    (наряд outside-check, дошедший до стоп-знака 3): node-dispatched с именем
    LLM-агента, node-progress, node-settled и node-dispatched узла без
    LLM-агента — команды процесса.
  - `run-known.ndjson` — `.work-orders/wo-36a1bcd7ba8e/runs/1/stream.ndjson`
    (дымовой наряд outside-check, исход «не доведено»): run-started,
    actor-created, node-queued, node-executing, artifact-published файловый
    и «Отчёт запуска», usage-updated, run-settled.
  - `run-finding.ndjson` — производная: строки report с находкой в журналах
    нет; конверт выведен по образцу строки таблицы, `artifactId` опущен —
    вызов `report(finding)` его не передаёт; предмет находки — по форме
    из файла процесса. Форма до живой проверки — задача 6.2.

Строка чужого запуска в `run-progress.ndjson` — производная: копия строки
run-launched с заменённым идентификатором запуска.

Значения `instructionsHead` (node-dispatched) и `persona.system`
(actor-created) заменены заглушкой «Заглушка: …» — текст заданий субагентов
в фикстуры не попадает; строки с заглушкой — производные.
