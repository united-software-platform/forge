// Задача 1.1: пространство имён модуля из проекта и модели записи рабочего
// каталога — дельта model-formation, требования «Пространство имён модуля
// выводится из проекта и модели» и «Запись рабочего каталога задаёт
// идентичность модуля»; задача 1.2 изменения project-model — правила имён
// переехали в домен корня и дополнены обратным разбором пакета. Чистый код
// Домена, buf не нужен.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ModuleNamespace } from '../../src/data-model/index.ts';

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

test('обратный разбор пакета: имена с дефисами', () => {
  // Сценарий «Дефисы в имени модели» изменения project-model: пакет
  // shop.order_item.v1 — модель order-item.
  assert.deepEqual(ModuleNamespace.parsePackage('shop.order_item.v1'), { project: 'shop', model: 'order-item' });
  assert.deepEqual(ModuleNamespace.parsePackage('my_shop.orders.v1'), { project: 'my-shop', model: 'orders' });
});

test('обратный разбор пакета: круглый путь from → parse', () => {
  const ns = ModuleNamespace.from('experience', 'achievement-case');
  assert.deepEqual(ModuleNamespace.parsePackage(ns.packageName), { project: 'experience', model: 'achievement-case' });
});

test('обратный разбор пакета: пакет иного вида — null', () => {
  assert.equal(ModuleNamespace.parsePackage(''), null);
  assert.equal(ModuleNamespace.parsePackage('forge.example'), null);
  assert.equal(ModuleNamespace.parsePackage('shop.orders.v2'), null);
  assert.equal(ModuleNamespace.parsePackage('shop.orders.items.v1'), null);
  // Сегмент с цифры пакетом не бывает — from его отвергает.
  assert.equal(ModuleNamespace.parsePackage('shop.1order.v1'), null);
});
