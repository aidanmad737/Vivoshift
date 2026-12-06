// Done means: Weekly keeps at most 3 blocks side by side per cluster, and when a cluster overflows,
// long / merged blocks stay visible while short ones go into "+N more".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayjs } from '../../src/lib/time';
import { clusterLayout, clusterLayoutCapped, piecePriority, type DayPiece } from '../../src/schedule/views/layout';

const MIN = (32 / 56) * 60;

function piece(key: string, startH: number, endH: number, shiftCount = 1): DayPiece {
  const shifts = Array.from({ length: shiftCount }, (_, i) => ({ id: `${key}-${i}` }) as DayPiece['shifts'][number]);
  return { key, shifts, start: dayjs(), end: dayjs(), startMin: startH * 60, endMin: endH * 60, cont: false, merged: shiftCount > 1 };
}

test('clusters that fit keep the plain column layout', () => {
  const items = [piece('a', 9, 17), piece('b', 9, 12), piece('c', 13, 15)];
  const { visible, overflow } = clusterLayoutCapped(items, MIN, 3, piecePriority);
  assert.equal(overflow.length, 0);
  assert.deepEqual(
    visible.map((p) => [p.item.key, p.col, p.cols]),
    clusterLayout(items, MIN).map((p) => [p.item.key, p.col, p.cols]),
  );
});

test('early short shifts no longer push a long merged block into "+N more"', () => {
  // Three short shifts at 8:00 take the first three columns in start order; the merged 9-17 block
  // (5 employees) would be the one hidden by a start-ordered layout.
  const items = [piece('s1', 8, 9), piece('s2', 8, 9), piece('s3', 8, 9), piece('merged', 8.5, 17, 5)];
  const plain = clusterLayout(items, MIN);
  assert.ok(plain.find((p) => p.item.key === 'merged')!.col >= 3, 'precondition: plain layout hides the merged block');

  const { visible, overflow } = clusterLayoutCapped(items, MIN, 3, piecePriority);
  const keys = visible.map((p) => p.item.key);
  assert.ok(keys.includes('merged'), 'merged block must stay visible');
  assert.equal(visible.length, 3);
  assert.ok(visible.every((p) => p.col < 3 && p.cols === 3));
  assert.equal(overflow.length, 1);
  assert.equal(overflow[0].items.length, 1);
  assert.equal(overflow[0].top, 8 * 60);
});

test('longer shifts win over shorter ones and visible blocks never overlap in a column', () => {
  const items = [piece('a', 6, 7), piece('b', 6, 7), piece('c', 6, 7), piece('d', 6, 7), piece('long', 6.5, 14), piece('mid', 6.5, 10)];
  const { visible, overflow } = clusterLayoutCapped(items, MIN, 3, piecePriority);
  const keys = visible.map((p) => p.item.key);
  assert.ok(keys.includes('long') && keys.includes('mid'));
  for (const a of visible)
    for (const b of visible) {
      if (a === b || a.col !== b.col) continue;
      const aEnd = Math.max(a.item.endMin, a.item.startMin + MIN);
      const bEnd = Math.max(b.item.endMin, b.item.startMin + MIN);
      assert.ok(aEnd <= b.item.startMin || bEnd <= a.item.startMin, `${a.item.key} and ${b.item.key} overlap in column ${a.col}`);
    }
  const hidden = overflow.flatMap((o) => o.items.map((i) => i.key));
  assert.equal(hidden.length + visible.length, items.length);
});
