'use strict';
const path = require('node:path');
const id = process.argv[2];
const sm = process.cwd();
const { getMemoryContext } = require(path.join(sm, 'src/config'));
const context = getMemoryContext(id);
if (context.layout !== 'memory-v1' || context.memoryId !== id) throw Error('invalid memory target');
const { createReaders } = require(path.join(sm, 'src/mcp/readers'));
const all = createReaders(id).listFeelings();
const refs = [];
let bytes = 0;
for (const row of all.reverse()) {
  if (row.summary_mode === 'hidden') continue;
  const text = row.summary_mode === 'coarse' ? row.coarse_summary : row.content;
  if (!text?.trim()) continue;
  const size = Buffer.byteLength(JSON.stringify(text));
  if (size + bytes > 12000) continue;
  bytes += size;
  refs.push({ id: row.id, date: row.source_date, text });
  if (refs.length >= 32) break;
}
process.stdout.write(JSON.stringify({ version: 1, selected: refs.reverse(), total: all.length }));
