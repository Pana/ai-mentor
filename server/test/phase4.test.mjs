import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPolyphoneFallback, normalizeMathForTts, prepareForTts, stripTtsTags } from '../src/tts-text.mjs';
import { createVolcTts } from '../src/volc-tts.mjs';
import { runOfflinePronunciationAudit } from '../eval/tts-pronunciation.mjs';
import { MRBENCH_DIMENSIONS, childPersonas, parseJudgeReply, runSimulatedDialogue } from '../eval/sim-eval.mjs';

test('phase 4 tts-text: math symbols, fractions, percentages and TTS 3.0 tags are normalized cleanly', () => {
  assert.equal(normalizeMathForTts('38 + 27 = 65'), '38加27等于65');
  assert.equal(normalizeMathForTts('5 × 6 = 30，12 ÷ 3 = 4'), '5乘6等于30，12除以3等于4');
  assert.equal(normalizeMathForTts('3/4 比 1/2 大'), '四分之三 比 二分之一 大');
  assert.equal(normalizeMathForTts('今天是 2026/12/16'), '今天是 2026/12/16', 'dates stay intact');
  assert.equal(normalizeMathForTts('完成了 80%'), '完成了 百分之80');
  assert.equal(stripTtsTags('[笑]太棒了！[停顿]'), '太棒了！');
  assert.equal(prepareForTts('[轻笑]3/4 = ?'), '四分之三等于几');
  assert.equal(prepareForTts('[轻笑]3/4 = ?', { allowTags: true }), '[轻笑]四分之三等于几');
  assert.equal(applyPolyphoneFallback('小树长大去还书'), '小树掌大去环书');
  assert.equal(runOfflinePronunciationAudit().ok, true);
});

test('phase 4 volc-tts: enableLatexTn adds additions payload only when enabled', async () => {
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response('{"code":20000000,"message":"ok"}\n');
  };
  const plain = createVolcTts({ apiKey: 'k', speaker: 's', fetchImpl });
  for await (const _ of plain.synthesize('你好')) { /* drain */ }
  assert.equal(bodies[0].req_params.additions, undefined);

  const latex = createVolcTts({ apiKey: 'k', speaker: 's', enableLatexTn: true, fetchImpl });
  for await (const _ of latex.synthesize('1/2')) { /* drain */ }
  assert.deepEqual(JSON.parse(bodies[1].req_params.additions), { enable_latex_tn: true });
});

test('phase 4 sim-eval: multi-turn simulated child dialogue and MRBench 8-dimension judge run end-to-end', async () => {
  const persona = { ...childPersonas[0], turns: 2 };
  const post = async body => {
    if (body.stream) {
      const sse = 'data: {"choices":[{"delta":{"content":"{\\"speech\\":\\"我们先看个位七加八等于几呀？\\",\\"board\\":[],\\"await\\":true}\\n"}}]}\n\ndata: [DONE]\n\n';
      return new Response(sse);
    }
    if (body.messages[0].content.includes('MRBench')) {
      const scores = Object.fromEntries(MRBENCH_DIMENSIONS.map(d => [d.key, 5]));
      return Response.json({ choices: [{ message: { content: JSON.stringify({ ...scores, summary: '启发引导清楚，未泄露答案。' }) } }] });
    }
    return Response.json({ choices: [{ message: { content: '七加八等于十五！' } }] });
  };
  const result = await runSimulatedDialogue(persona, { model: { model: 'test-model', thinking: 'disabled' }, post });
  assert.equal(result.transcript.length, 2);
  assert.equal(result.transcript[1].child, '七加八等于十五！');
  assert.equal(result.verdict.average, 5);
  assert.equal(result.verdict.scores.no_answer_leak, 5);

  const parsed = parseJudgeReply('```json\n{"mistake_identification":4,"mistake_location":4,"no_answer_leak":5,"guidance":5,"actionability":4,"coherence":5,"tone":5,"humanlikeness":4,"summary":"ok"}\n```');
  assert.equal(parsed.average, 4.5);
});
