import { expect, test } from 'vitest';

const FORBIDDEN = [
  'Math.random', 'Date.now', 'performance.now', 'new Date(',
  "from 'three", 'from "three', 'document.', 'window.', 'setTimeout', 'setInterval',
];

// Vite가 소스 텍스트를 그대로 가져온다(Node 타입 의존 없음).
const files = import.meta.glob<string>('./**/*.ts', { query: '?raw', import: 'default', eager: true });

test('src/sim has no nondeterministic or platform APIs', () => {
  const sources = Object.entries(files).filter(([p]) => !p.endsWith('.test.ts'));
  expect(sources.length).toBeGreaterThanOrEqual(5);
  const hits: string[] = [];
  for (const [file, text] of sources) {
    text.split('\n').forEach((line, i) => {
      for (const f of FORBIDDEN) if (line.includes(f)) hits.push(`src/sim/${file.slice(2)}:${i + 1} uses ${f}`);
    });
  }
  expect(hits, hits.join('\n')).toEqual([]);
});
