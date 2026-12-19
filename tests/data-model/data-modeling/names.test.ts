// Задача 1.1: пространство имён модуля из проекта и модели записи рабочего
// каталога — дельта model-formation, требования «Пространство имён модуля
// выводится из проекта и модели» и «Запись рабочего каталога задаёт
// идентичность модуля». Чистый код Домена, buf не нужен.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ModuleNamespace } from '../../../src/data-model/data-modeling/domain/names.ts';

test('пространство имён: пакет и файл из проекта и модели', () => {
  // Сценарий «Пространство имён»: experience + achievement-case.
  const ns = ModuleNamespace.from('experience', 'achievement-case');
  assert.equal(ns.packageName, 'experience.achievement_case.v1');
  assert.equal(ns.modelFilePath, 'proto/experience/achievement_case/v1/achievement_case.proto');
});

test('пространство имён: дефисы проекта заменяются подчёркиваниями', () => {
  // Сценарий «Проект с дефисом»: my-shop + orders.
  const ns = ModuleNamespace.from('my-shop', 'orders');
  assert.equal(ns.packageName, 'my_shop.orders.v1');
  assert.equal(ns.modelFilePath, 'proto/my_shop/orders/v1/orders.proto');
});

test('пространство имён: сегмент с цифры отвергается', () => {
  // Сценарий «Сегмент с цифры»: 3d-scene — пакет proto так не называется.
  assert.throws(() => ModuleNamespace.from('experience', '3d-scene'), /с цифры/);
  assert.throws(() => ModuleNamespace.from('3d-shop', 'orders'), /с цифры/);
});

test('пространство имён: имя вне правила отвергается', () => {
  // Сценарий «Имя в записи вне правила»: Shop_Orders, пустое имя, слэш.
  assert.throws(() => ModuleNamespace.from('experience', 'Shop_Orders'), /вне правила/);
  assert.throws(() => ModuleNamespace.from('', 'orders'), /вне правила/);
  assert.throws(() => ModuleNamespace.from('united/experience', 'orders'), /вне правила/);
});
