const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (mod, filename) => {
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, filename);
};
const { callEvrenApiWithMeta } = require('../lib/evren.ts');
const { normalizeVersionEntry } = require('../lib/db.types.ts');
const { formatObservedModels } = require('../lib/evren-metrics-display.ts');
const { getObsoleteEvrenControlError } = require('../lib/evren-request.ts');
const { readRoutePolicy, formatRoutePolicy, formatVersionRoutePolicy, formatDisabledDetectionNote } = require('../lib/evren-route-policy.ts');
const tc = { type: 'multi_turn', turns: ['hello', 'quieter'], eval_context: { flash_model: 'wrong', disable_p0: true, disable_p1: 'true', memory_context: 'fixture' } };
const base = { flash_model: 'gemini-3.8-flash', total_tokens: 87, reasoning_tokens: 80 };
const legacy = { ...base, route_controls_version: 1, disable_p0: false, disable_p1: false };
const policy = (p0 = false, p1 = false) => ({ ...base, route_controls_version: 2,
  global_p0_enabled: p0, global_p1_enabled: p1, requested_disable_p0: false,
  requested_disable_p1: false, disable_p0: !p0, disable_p1: !p1 });
const version = (metrics, eval_config) => ({ version_id: 'v', version_name: 'candidate', eval_config,
  run_count_requested: 1, evidence_source: 'automated', comparison_basis_run_index: 1,
  runs: [{ run_id: 'r', run_index: 1, turns: metrics.map(m => ({ response: ['ok'], detected_flags: '', metrics: m })) }] });
async function withResponse(responses, check) {
  const originalFetch = global.fetch;
  global.fetch = async (_url, options) => {
    if (check) check(JSON.parse(options.body));
    return new Response(JSON.stringify({ evren_responses: responses, code_source: 'auto-eval @ test', eval_user_id: 'synthetic' }));
  };
  try { return await callEvrenApiWithMeta('https://eval.example.test', tc); }
  finally { global.fetch = originalFetch; }
}
const responses = (metrics) => [1, 2].map(() => ({ response: ['hello'], metrics }));

test('messages-only request ignores saved overrides and retains observed evidence', async () => {
  const metrics = { observed_models: ['gemini-3.8-flash'], observed_provider_models: ['provider-model'],
    model_policy: 'staging_runtime_unchanged', calls: [{ model: 'gemini-3.8-flash' }], total_tokens: 87 };
  const trace = { primary_agent: 'coaching', active_gates: [], main_chat_flow: 'shared_companion',
    safety_handling: 'prompt_only', legacy_route_assessment: 'not_run' };
  const rawFlags = '- legacy_route_assessment = not_run';
  const result = await withResponse(responses(metrics).map(r => ({ ...r, route_trace: trace, detected_flags: rawFlags })), body => {
    assert.deepEqual(body, { messages: tc.turns });
  });
  const run = { run_id: 'r', run_index: 1, turns: result.outputs.map(o => ({ response: o.evren_response,
    detected_flags: o.detected_states, route_trace: o.route_trace, metrics: o.metrics })),
    code_source: result.codeSource.text, eval_user_id: result.evalUserId, request_duration_seconds: result.requestDurationSeconds };
  const restored = normalizeVersionEntry(JSON.parse(JSON.stringify({ ...version([]), runs: [run] })));
  assert.deepEqual(restored.runs[0], run);
  assert.equal(restored.eval_config, undefined);
  assert.equal(restored.runs[0].turns[0].detected_flags, rawFlags);
  assert.deepEqual(restored.runs[0].turns[0].route_trace, trace);
  assert.equal(formatVersionRoutePolicy(restored), 'Legacy route assessment: not run');
  assert.equal(formatObservedModels(metrics), 'Observed: gemini-3.8-flash');
});

test('accepts legacy v1 and server v2 effective settings for all route combinations', async () => {
  for (const p0 of [false, true]) for (const p1 of [false, true]) {
    for (const metrics of [{ ...legacy, disable_p0: p0, disable_p1: p1 }, policy(p0, p1)]) {
      const result = await withResponse(responses(metrics));
      assert.deepEqual(result.outputs[0].metrics, metrics);
      assert.equal(readRoutePolicy(metrics).disableP0, metrics.disable_p0);
      assert.equal(readRoutePolicy(metrics).disableP1, metrics.disable_p1);
    }
  }
});

test('old malformed control metadata is retained as evidence, not used to validate new runs', async () => {
  const invalid = [{ ...legacy, route_controls_version: 3 }, { ...legacy, disable_p0: 'false' },
    { ...policy(), global_p0_enabled: undefined }, { ...policy(), requested_disable_p1: undefined },
    { ...policy(), global_p1_enabled: 'false' }, { ...policy(), disable_p0: false }];
  for (const metrics of invalid) {
    const result = await withResponse([{ response: ['ok'], metrics: policy() }, { response: ['ok'], metrics }]);
    assert.deepEqual(result.outputs[1].metrics, JSON.parse(JSON.stringify(metrics)));
    assert.equal(readRoutePolicy(metrics), null);
  }
});

test('always rejects missing or incomplete conversations without relying on a model switch', async () => {
  for (const items of [undefined, [], [{ response: ['partial'] }], responses(base).concat({ response: ['extra'] })]) {
    await assert.rejects(withResponse(items), /no conversation|incomplete turns/);
  }
});

test('accepts any observed model and complete replies without optional metrics', async () => {
  for (const items of [responses({ observed_models: ['another-model'] }), responses(null)]) {
    const result = await withResponse(items);
    assert.equal(result.outputs.length, 2);
    assert.deepEqual(result.outputs[0].metrics, items[0].metrics);
  }
});

test('empty input is rejected before any request', async () => {
  await assert.rejects(callEvrenApiWithMeta('https://eval.example.test', { input_message: '  ' }), /no user messages/);
});

test('transport and provider errors stay visible without a model switch', async () => {
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => { throw new Error('synthetic connection failure'); };
    await assert.rejects(callEvrenApiWithMeta('https://eval.example.test', tc), /request .* failed: synthetic connection failure/);
    global.fetch = async () => new Response('synthetic provider failure', { status: 502 });
    await assert.rejects(callEvrenApiWithMeta('https://eval.example.test', tc), /Evren API error: 502.*synthetic provider failure/);
    global.fetch = async () => new Response('not JSON');
    await assert.rejects(callEvrenApiWithMeta('https://eval.example.test', tc), SyntaxError);
  } finally { global.fetch = originalFetch; }
});

test('historical requested flags remain distinct from actual settings and are not rewritten', () => {
  const old = version([null], { flash_model: base.flash_model, disable_p0: false, disable_p1: true });
  const restored = normalizeVersionEntry(JSON.parse(JSON.stringify(old)));
  assert.equal(formatVersionRoutePolicy(restored), 'Requested P0: enabled · P1: disabled (actual settings not reported)');
  assert.deepEqual(restored.eval_config, old.eval_config);
  assert.deepEqual(restored.runs[0].turns, old.runs[0].turns);
  assert.equal(formatVersionRoutePolicy(version([policy()], old.eval_config)), 'Actual P0: disabled · P1: disabled');
});

test('missing, partial and changing policy never becomes an invented enabled/disabled summary', () => {
  assert.equal(formatRoutePolicy(null), null);
  assert.equal(formatRoutePolicy({ route_controls_version: 2 }), null);
  assert.equal(formatVersionRoutePolicy(version([null])), 'Routing: not reported');
  assert.equal(formatVersionRoutePolicy(version([], { flash_model: base.flash_model, route_policy: 'server' })), 'Routing: server controlled (actual settings not reported)');
  assert.equal(formatVersionRoutePolicy(version([policy(), null])), 'Routing: partially recorded; see turn details');
  assert.equal(formatVersionRoutePolicy(version([policy(), policy(true, false)])), 'Routing varies by turn');
});

test('disabled-detection explanation depends on saved evidence, not current server assumptions', () => {
  assert.equal(formatDisabledDetectionNote(legacy), null);
  assert.equal(formatDisabledDetectionNote(null), null);
  assert.match(formatDisabledDetectionNote(policy()), /^P0\/P1 detection was disabled/);
  assert.match(formatDisabledDetectionNote(policy(true, false)), /^P1 detection was disabled/);
  assert.match(formatDisabledDetectionNote(policy(false, true)), /^P0 detection was disabled/);
  assert.equal(formatDisabledDetectionNote(policy(true, true)), null);
  const historical = { ...policy(true, true), requested_disable_p0: true, disable_p0: true };
  assert.equal(formatRoutePolicy(historical), 'Actual P0: disabled · P1: enabled');
});


test('missing optional route and flag evidence does not block complete replies', async () => {
  const result = await withResponse(responses(base));
  assert.equal(result.outputs.length, 2);
  assert.deepEqual(result.outputs[0].evren_response, ['hello']);
  assert.equal(result.outputs[0].route_trace, null);
  assert.equal(result.outputs[0].detected_states, '');
  assert.equal(formatVersionRoutePolicy(version([base, base])), 'Routing: not reported');
});


test('model labels distinguish observations from historical requests and missing evidence', () => {
  assert.equal(formatObservedModels({ calls: [{ model: 'actual-a' }, { model: 'actual-b' }, { model: 'actual-a' }], flash_model: 'requested' }), 'Observed: actual-a, actual-b');
  assert.equal(formatObservedModels({ effective_models: ['historical-actual'], flash_model: 'requested' }), 'Observed: historical-actual');
  assert.equal(formatObservedModels({ flash_model: 'historical-request' }), 'Historical requested model: historical-request');
  assert.equal(formatObservedModels({ calls: [] }), 'Model not reported');
});

test('all run and add-version handlers use the same switch-free backend client', () => {
  for (const path of ['app/api/evaluate/run/route.ts', 'app/api/evaluate/run/stream/route.ts',
    'app/api/sessions/[id]/add-version/route.ts', 'app/api/sessions/[id]/add-version/stream/route.ts']) {
    const text = fs.readFileSync(require('node:path').join(__dirname, '..', path), 'utf8');
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const calls = [];
    function visit(node) {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'callEvrenApiWithMeta') calls.push(node);
      ts.forEachChild(node, visit);
    }
    visit(source);
    assert.equal(calls.length, 1, path);
    assert.equal(calls[0].arguments.length, 2, path);
    assert.doesNotMatch(text, /evren_flash_model|evalConfig|eval_config:/, path);
    assert.match(text, /getAnthropicEvalApiKey/, 'judge settings remain separate');
    assert.match(text, /getObsoleteEvrenControlError\(body\)/, 'reject stale browser controls');
  }
});

test('stale browser switches are rejected while judge choices and historical data remain valid', () => {
  for (const field of ['evren_flash_model', 'flash_model', 'disable_p0', 'disable_p1']) {
    for (const value of [false, true, null, 'gemini-2.5-flash']) {
      assert.match(getObsoleteEvrenControlError({ [field]: value }), /Refresh this page/);
    }
  }
  assert.equal(getObsoleteEvrenControlError({ model_name: 'judge-model', summarizer_model: 'summary-model' }), null);
  assert.equal(getObsoleteEvrenControlError({}), null);
  // Stored historical settings are evidence, not a new request-level control.
  assert.equal(getObsoleteEvrenControlError({ eval_config: { flash_model: 'old-model', disable_p0: true } }), null);
});
