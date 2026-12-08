import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAgyUsage } from '../server/dist/system/agy-usage.js';

test('groups CLI quotas and marks epoch resets as unknown', () => {
  const { groups, hasOtherLines } = parseAgyUsage([
    'Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-15T05:46:49Z',
    'Gemini Models\tFive Hour Limit Remaining\t25.5%\t2026-12-08T10:46:49Z',
    'Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z',
    'Claude and GPT models\tFive Hour Limit Remaining\t0%\t1970-01-01T00:00:00Z',
  ].join('\n'));
  assert.equal(hasOtherLines, false);
  assert.deepEqual(groups.map(group => group.name), ['Gemini Models', 'Claude and GPT models']);
  assert.deepEqual(groups[0].limits.map(limit => limit.percent), [100, 25.5]);
  assert.equal(groups[0].limits[0].resetsAt, '2026-12-15T05:46:49.000Z');
  assert.deepEqual(groups[1].limits.map(limit => limit.resetsAt), [null, null]);
  assert.equal(groups[1].limits[1].percent, 0);
});

test('keeps counts as text and flags unfamiliar output for raw fallback', () => {
  const { groups, hasOtherLines } = parseAgyUsage('Report header\nModel A  Daily Limit Remaining  12 requests  N/A\nModel B\tDaily\t125%\tinvalid');
  assert.equal(hasOtherLines, true);
  assert.deepEqual(groups[0].limits[0], { label: 'Daily Limit Remaining', remaining: '12 requests', percent: null, resetsAt: null });
  assert.equal(groups[1].limits[0].percent, null);
  assert.deepEqual(parseAgyUsage('Unexpected format'), { groups: [], hasOtherLines: true });
});
