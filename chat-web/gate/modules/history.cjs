'use strict';
// The UI chooses a number of completed turns, not a number of individual bubbles.
// Stop reading as soon as the raw UTF-8 text alone would exceed the maximum
// history budget. Model serialization applies the tighter per-request budget.
function historyFor(db, pairs, maxHistoryBytes) {
  if (!Number.isSafeInteger(pairs) || pairs < 0) throw RangeError('invalid pairs');
  if (!pairs) return [];
  const newest = db.prepare(
    'SELECT seq,prompt,answer,sent,finished FROM turns WHERE answer IS NOT NULL AND problem IS NULL ORDER BY seq DESC LIMIT ?',
  );
  const turns = [];
  let bytes = 0;
  for (const row of newest.iterate(pairs)) {
    bytes += Buffer.byteLength(row.prompt) + Buffer.byteLength(row.answer);
    if (bytes > maxHistoryBytes) break;
    turns.push(row);
  }
  return turns.reverse().flatMap((r) => [
    {
      seq: r.seq * 2 - 1,
      role: 'user',
      text: r.prompt,
      createdAt: new Date(r.sent).toISOString(),
      kind: 'message',
    },
    {
      seq: r.seq * 2,
      role: 'assistant',
      text: r.answer,
      createdAt: new Date(r.finished).toISOString(),
      kind: 'message',
    },
  ]);
}
module.exports = { historyFor };
