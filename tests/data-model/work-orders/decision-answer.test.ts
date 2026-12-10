// Задача 3.2: сборка текста ответа процессу — строки сверяются дословно
// с таблицей D7 проекта; проверка решений отклоняет недопустимые вводы.

import test from 'node:test';
import assert from 'node:assert/strict';
import { decisionAnswer, decisionProblem } from '../../../src/data-model/work-orders/domain/decision-answer.ts';

test('D7: продолжить — первые слова по decider, затем действие', () => {
  assert.equal(decisionAnswer({ decider: 'human', action: 'continue' }, 1), 'отвечает человек: продолжить');
  assert.equal(decisionAnswer({ decider: 'agent', action: 'continue' }, 2), 'отвечает агент: продолжить');
});

test('D7: доработать — действие, причина и новая редакция Намерения', () => {
  assert.equal(
    decisionAnswer({ decider: 'human', action: 'rework', reason: 'добавить сущность Платёж' }, 1),
    'отвечает человек: доработать. Что изменить: добавить сущность Платёж',
  );
  assert.equal(
    decisionAnswer({ decider: 'human', action: 'rework', reason: 'добавить сущность Платёж', intent: 'Модель заказов и платежей' }, 1),
    'отвечает человек: доработать. Что изменить: добавить сущность Платёж. Намерение в новой редакции: Модель заказов и платежей',
  );
  assert.equal(
    decisionAnswer({ decider: 'agent', action: 'rework', reason: 'уточнить атрибут' }, 2),
    'отвечает агент: доработать. Что изменить: уточнить атрибут',
  );
});

test('D7: прекратить — первые слова и действие', () => {
  assert.equal(decisionAnswer({ decider: 'human', action: 'stop' }, 1), 'отвечает человек: прекратить');
  assert.equal(decisionAnswer({ decider: 'agent', action: 'stop' }, 2), 'отвечает агент: прекратить');
});

test('D7: согласование — две строки сторон, отсутствие — «решения нет»', () => {
  assert.equal(
    decisionAnswer({ decider: 'human', business: 'Бизнес согласен', development: 'Разработка согласна' }, 3),
    'отвечает человек:\nБизнес: Бизнес согласен\nРазработка: Разработка согласна',
  );
  assert.equal(
    decisionAnswer({ decider: 'human', business: 'Бизнес согласен' }, 3),
    'отвечает человек:\nБизнес: Бизнес согласен\nРазработка: решения нет',
  );
  assert.equal(
    decisionAnswer({ decider: 'human' }, 3),
    'отвечает человек:\nБизнес: решения нет\nРазработка: решения нет',
  );
});

test('проверка: «доработать» без причины отклоняется', () => {
  assert.match(decisionProblem({ decider: 'human', action: 'rework' }, 1) ?? '', /причину/);
  assert.match(decisionProblem({ decider: 'human', action: 'rework', reason: '   ' }, 2) ?? '', /причину/);
  assert.equal(decisionProblem({ decider: 'human', action: 'rework', reason: 'причина' }, 1), undefined);
});

test('проверка: новая редакция Намерения — только стоп-знак 1', () => {
  assert.equal(decisionProblem({ decider: 'human', action: 'rework', reason: 'r', intent: 'новое' }, 1), undefined);
  assert.match(decisionProblem({ decider: 'human', action: 'rework', reason: 'r', intent: 'новое' }, 2) ?? '', /только на стоп-знаке 1/);
});

test('проверка: на стоп-знаке 3 решают люди', () => {
  assert.match(decisionProblem({ decider: 'agent', business: 'x' }, 3) ?? '', /решают люди/);
  assert.equal(decisionProblem({ decider: 'human', business: 'x', development: 'y' }, 3), undefined);
});

test('проверка: формулировки сторон — только стоп-знак 3; действие — только 1 и 2', () => {
  assert.match(decisionProblem({ decider: 'human', action: 'continue', business: 'x' }, 1) ?? '', /только на стоп-знаке 3/);
  assert.match(decisionProblem({ decider: 'human' }, 1) ?? '', /без действия/);
  assert.match(decisionProblem({ decider: 'human', action: 'continue' }, 3) ?? '', /действие не задаётся/);
});
