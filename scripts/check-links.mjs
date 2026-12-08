// Проверка относительных ссылок и якорей в документах — по правилам GitHub.
// Запуск: node scripts/check-links.mjs <корень> <документ> [<документ> ...]
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const root = process.argv[2];
const files = process.argv.slice(3);

// Знаки, кроме букв, цифр, пробелов и дефисов, убираются; каждый пробел становится дефисом, схлопывания нет.
const slug = (heading) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');

const anchorsOf = (text) =>
  new Set([...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => slug(m[1])));

let total = 0;
let broken = 0;

for (const rel of files) {
  const file = resolve(root, rel);
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const href = m[1];
    if (/^https?:/.test(href)) continue;
    total += 1;
    const [path, anchor] = href.split('#');
    const target = path ? resolve(dirname(file), path) : file;
    if (!existsSync(target)) {
      broken += 1;
      console.log(`НЕТ ФАЙЛА  ${rel}: ${href}`);
      continue;
    }
    if (anchor && !anchorsOf(readFileSync(target, 'utf8')).has(anchor)) {
      broken += 1;
      console.log(`НЕТ ЯКОРЯ  ${rel}: ${href}`);
    }
  }
}

console.log(`ссылок: ${total}, битых: ${broken}`);
process.exit(broken ? 1 : 0);
