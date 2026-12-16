import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateTurnCostCny, isDeepSeekPeak, summarizeCosts } from '../src/cost.mjs';
import { timingLine } from '../src/teacher.mjs';
import { parseLine, report } from '../../scripts/teacher-timing-report.mjs';
import { buildDraftCases } from '../../scripts/export-feedback-cases.mjs';

test('phase 5 cost: estimates per-turn and per-minute cost and Beijing weekday peak pricing', () => {
  // Wed 2026-12-16 16:30 Beijing time (08:30 UTC) -> peak
  assert.equal(isDeepSeekPeak(new Date('2026-12-16T08:30:00Z')), true);
  // Wed 2026-12-16 20:30 Beijing time (12:30 UTC) -> off-peak
  assert.equal(isDeepSeekPeak(new Date('2026-12-16T12:30:00Z')), false);
  // Sat 2026-12-19 16:30 Beijing time (08:30 UTC) -> weekend off-peak
  assert.equal(isDeepSeekPeak(new Date('2026-12-19T08:30:00Z')), false);

  const normal = estimateTurnCostCny({ speech: 3000, prompt: 5000, ttsChars: 60, segments: 2 }, { peak: false });
  const peak = estimateTurnCostCny({ speech: 3000, prompt: 5000, ttsChars: 60, segments: 2 }, { peak: true });
  assert.ok(normal.total > 0 && normal.total < 0.1, 'reasonable CNY per turn');
  assert.ok(peak.llm > normal.llm * 1.9, 'peak doubles DeepSeek LLM cost');
  assert.equal(peak.tts, normal.tts, 'TTS price does not change at peak');

  const summary = summarizeCosts([{ speech: 3000, prompt: 5000, ttsChars: 60, segments: 2 }]);
  assert.ok(Math.abs(summary.perMinute - summary.perTurn * 3) < 1e-9);
});

test('phase 5 timing report: parses ttsChars and outputs per-minute cost breakdown', () => {
  const line = timingLine({ kind: 'voice', speech: 2000, endpoint: 'mic', asr: 120, model: 600, tts: 400, first: 1120,
    total: 2200, segments: 2, retries: 0, ttsErrors: 0, ttsChars: 48, prompt: 5200, history: 4, result: 'done' });
  assert.match(line, /合成 48字/);
  const parsed = parseLine(line);
  assert.equal(parsed.ttsChars, 48);
  const text = report([parsed]);
  assert.match(text, /成本估算/);
  assert.match(text, /放学高峰/);
});

test('phase 5 feedback export: converts open feedback rows into sanitized draft cases', () => {
  const drafts = buildDraftCases([
    { id: 'fb-1', category: 'wrong_answer', note: '把十位加错了', summary: '小熊说：38+27=55' },
    { id: 'fb-2', category: 'bad_pronunciation', note: '长大读错了', summary: '小熊说：小树长大' }
  ]);
  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].tier, 'regression');
  assert.equal(drafts[0].kind, 'homework');
  assert.equal(drafts[1].category, 'bad_pronunciation');
});
