import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import * as api from '../notebooklm-api.js';
import * as runtime from '../runtime-policy.js';
import * as fallback from '../source-import.js';
import * as detection from '../detection-policy.js';
import * as pdf from '../pdf-file-policy.js';
import * as permissions from '../site-permissions.js';
import * as i18n from '../i18n.js';
import * as jobs from '../job-queue.js';
import * as settings from '../settings.js';
import * as usage from '../usage.js';
import * as pageText from '../page-text.js';
import { withRequestDeadline, withStallDeadline } from '../request-deadline.js';

// Run the shipped worker with real policy modules and controlled browser/service IO.
const source = (await readFile(new URL('../background.js', import.meta.url), 'utf8'))
  .replace(/^import\s+[\s\S]*?from\s+'[^']+';\r?\n/gm, '');

async function worker({ failInitialQueueRead = false, initialQueue = null, initialFiles = [], initialTargets = {} } = {}) {
  const data = { pipelineState: { status: 'idle' }, userSettings: { chimeEnabled: false, notificationEnabled: false } };
  Object.defineProperty(data, 'pipelineState', {
    get: () => data.jobQueue?.jobs.at(-1) || { status: 'idle' },
    set: state => { data.jobQueue = { version: 1, paused: false, jobs: state.runId ? [structuredClone(state)] : [] }; },
  });
  if (initialQueue) data.jobQueue = structuredClone(initialQueue);
  data.notificationTargets = structuredClone(initialTargets);
  const files = new Map(initialFiles);
  const logs = [];
  const notifications = [];
  const opened = [];
  const notificationEvents = {};
  let listener;
  let messageListener;
  const hooks = {};
  if (failInitialQueueRead) {
    hooks.read = key => {
      if (key === 'jobQueue') {
        hooks.read = null;
        throw new Error('Temporary queue read failure');
      }
    };
  }
  const noop = async () => {};
  const event = { addListener() {} };
  const apiMocks = Object.fromEntries(Object.entries(api).map(([key, value]) => [key,
    typeof value === 'function' ? () => { throw new Error(`Unexpected service call ${key}`); } : value]));
  const context = vm.createContext({
    ...apiMocks, ...runtime, ...fallback, ...detection, ...pdf, ...permissions, ...i18n, ...jobs, ...settings, ...usage, ...pageText, withRequestDeadline, withStallDeadline,
    createQueuedPdfStore: () => ({ put: async (id,file) => files.set(id,structuredClone(file)), get: async id => files.get(id), remove: async id => files.delete(id), prune: async () => {} }),
    console: Object.fromEntries(['log', 'warn', 'error'].map(level => [level, (...args) => logs.push([level, ...args])])),
    crypto: webcrypto, AbortController, URL, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, atob, btoa, setTimeout, clearTimeout, setInterval, clearInterval,
    chrome: {
      storage: { local: {
        async remove(key) { if(key!=='pipelineState') delete data[key]; },
        async get(key) { const result = structuredClone({ [key]: data[key] }); await hooks.read?.(key); return result; },
        async set(update) { await hooks.write?.(update); Object.assign(data, structuredClone(update)); },
      } },
      alarms: { get: async () => null, clear: noop, create: noop, onAlarm: { addListener(fn) { listener = fn; } } },
      action: { setBadgeText: noop, setBadgeBackgroundColor: noop },
      runtime: { getURL: path => `chrome-extension://scholarrelay-test/${path}`, onMessage: { addListener(fn) { messageListener = fn; } } },
      notifications: { onClicked: { addListener(fn) { notificationEvents.clicked = fn; } },
        onButtonClicked: { addListener(fn) { notificationEvents.button = fn; } }, onClosed: event, clear: noop,
        create: async (id, options) => notifications.push({ id, ...options }) },
      tabs: { get: async id => ({ id, url: 'https://example.org/paper.pdf' }), create: async options => opened.push(options.url) },
    },
  });
  vm.runInContext(source, context);
  await vm.runInContext('bootReconciliationPromise', context);
  await new Promise(resolve => setImmediate(resolve));
  const functions = vm.runInContext('({startPipelineRequest, stopPipelineRequest, tickArtifactPoll, tickSourcePoll, resumePdfFallback, reconcilePipelineRuntime, getQueue, decodeQueuedPdf, shouldRetainJobPdf, ensureBootReconciled, failPipeline, holdForSession, safeNotificationTarget, inspectNotebookCleanup, deleteJobNotebook})', context);
  return { data, logs, notifications, opened, notificationEvents, hooks, context, listener, messageListener, files, ...functions };
}

function sendWorkerMessage(workerState, message, sender = {}) {
  return new Promise(resolve => {
    const asyncResponse = workerState.messageListener(message, sender, resolve);
    if (asyncResponse !== true) resolve(undefined);
  });
}

test('completion and failure notifications use localized guidance without changing worker diagnostics', async () => {
  const catalog = JSON.parse(await readFile(new URL('../_locales/ko/messages.json', import.meta.url), 'utf8'));
  const w = await worker();
  w.data.userSettings.notificationEnabled = true;
  try {
    globalThis.chrome = { i18n: { getMessage(key, values) {
      return catalog[key]?.message.replace(/\$(\d+)/g, (_, index) => values[index - 1]) || '';
    } } };
    w.data.pipelineState = { ...running(), notebookTitle: 'My unchanged title' };
    await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
    assert.equal(w.notifications[0].title, 'Gemini Notebook 준비 완료!');
    assert.ok(w.notifications[0].message.includes('My unchanged title'));
    assert.equal(w.notifications[0].buttons[0].title, '노트북 열기');
    w.data.pipelineState = running([{status:'failed'}]);
    w.context.listArtifactStatuses = async () => new Map();
    await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
    assert.equal(w.notifications[1].title, 'ScholarRelay 오류');
    assert.match(w.notifications[1].message, /상세 내용/);
    assert.match(w.data.pipelineState.error, /All artifact generations failed/);
  } finally { delete globalThis.chrome; }
});

function running(tasks = []) {
  return { status: 'running', runId: 'old', step: 'wait_artifacts', notebookId: 'notebook',
    stepStartedAt: new Date().toISOString(), tasks };
}

test('audio submission uses the job snapshot after restart, not changed global preferences', async () => {
  for (const [length, code] of [['short', 1], ['default', 2], ['long', 3]]) {
    const job = { ...running(), step: 'wait_source', sourceId: 'source',
      settings: { ...settings.DEFAULT_SETTINGS, generateInfographic: false, audioLength: length, language: 'en', audioFormat: 'deep_dive', audioPrompt: 'private instructions', chimeEnabled: false, notificationEnabled: false } };
    const w = await worker({ initialQueue: { version: 1, paused: false, jobs: [job] } });
    Object.assign(w.data.userSettings, { audioLength: 'default', language: 'ko' });
    let submitted;
    w.context.listSources = async () => [{ id: 'source', status: api.SourceStatus.READY }];
    w.context.getNotebookTitle = async () => 'Paper';
    w.context.generateAudio = async (...args) => { submitted = args; return { taskId: 'audio-id', status: 'in_progress' }; };
    await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
    assert.equal(submitted[2], 'en');
    assert.equal(submitted[3], code);
    assert.equal(submitted[4], 1);
    assert.equal(submitted[5], 'private instructions');
    assert.deepEqual(JSON.parse(JSON.stringify(w.data.pipelineState.tasks[0].submittedAudioOptions)),
      { language: 'en', length: code, format: 1, instructionsPresent: true });
    assert.doesNotMatch(JSON.stringify(w.data.pipelineState.tasks), /private instructions/);
  }
});

test('partial listing metadata survives restart and never attaches to a different task', async () => {
  const w = await worker();
  w.data.pipelineState = running([{ type: 'audio', taskId: 'audio-id', status: 'in_progress', submittedAudioOptions: { length: 3 } }]);
  w.context.listArtifactStatuses = async () => new Map([
    ['audio-id', { taskId: 'audio-id', status: 'in_progress', durationSeconds: 1511.5, sourceCount: 1, serverAudioOptions: { length: 3, language: 'en' } }],
    ['unrelated-id', { taskId: 'unrelated-id', status: 'completed', durationSeconds: 9999 }],
  ]);
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  const restarted = await worker({ initialQueue: w.data.jobQueue });
  restarted.context.listArtifactStatuses = async () => new Map([
    ['audio-id', { taskId: 'audio-id', status: 'completed', serverAudioOptions: { format: 1 } }],
  ]);
  await restarted.listener({ name: runtime.PIPELINE_ALARM_NAME });
  const task = restarted.data.pipelineState.tasks[0];
  assert.equal(task.status, 'completed');
  assert.equal(task.durationSeconds, 1511.5);
  assert.equal(task.sourceCount, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(task.serverAudioOptions)), { length: 3, language: 'en', format: 1 });
  assert.equal(task.submittedAudioOptions.length, 3);
});

test('all-failed generation retains quota diagnostics and notifies with the affected artifact', async () => {
  const w = await worker();
  w.data.userSettings.notificationEnabled = true;
  w.context.listArtifactStatuses = async () => new Map();
  w.data.pipelineState = running([{ type: 'audio', status: 'failed', code: 'RATE_LIMITED', error: 'RATE_LIMITED: API limit' }]);
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.match(w.notifications[0].message, /Generation is limited.*Audio Overview/);
  assert.equal(w.data.pipelineState.tasks[0].code, 'RATE_LIMITED');
});

test('failed setup offers explicit cleanup without deleting the notebook automatically', async () => {
  const w = await worker();
  let deletions = 0;
  w.context.deleteNotebook = async () => { deletions++; };
  w.data.pipelineState = { ...running(), step: 'add_source', notebookId: 'notebook-owned' };
  await w.failPipeline('old', 'Source failed', 'notebook-owned');
  assert.equal(deletions, 0);
  assert.equal(w.data.pipelineState.cleanupAvailable, true);
  assert.equal(w.data.pipelineState.notebookId, 'notebook-owned');
});

test('cleanup inspection refuses notebooks with useful or possibly active artifacts', async () => {
  const w = await worker();
  w.data.pipelineState = { ...running(), status: 'error', step: 'error', notebookId: 'notebook-owned', cleanupAvailable: true };
  w.context.listSources = async () => [{ id: 'source-1', status: 3 }];
  w.context.listArtifactStatuses = async () => new Map([['artifact-1', { taskId: 'artifact-1', status: 'completed' }]]);
  await assert.rejects(w.inspectNotebookCleanup('old'), /completed or possibly active work/);
});

test('confirmed cleanup rechecks the notebook and deletes only the matching owned job', async () => {
  const w = await worker();
  let deletions = 0;
  w.data.pipelineState = { ...running(), status: 'error', step: 'error', notebookId: 'notebook-owned', notebookUrl: 'https://notebook.google.com/notebook/notebook-owned', cleanupAvailable: true };
  w.context.listSources = async () => [{ id: 'source-1', status: 4 }];
  w.context.listArtifactStatuses = async () => new Map([['artifact-1', { taskId: 'artifact-1', status: 'failed' }]]);
  w.context.deleteNotebook = async id => { assert.equal(id, 'notebook-owned'); deletions++; return { ok: true }; };
  const check = await w.inspectNotebookCleanup('old');
  const result = await w.deleteJobNotebook({ runId: 'old', snapshot: check.snapshot });
  assert.equal(result.ok, true);
  assert.equal(deletions, 1);
  assert.equal(w.data.pipelineState.cleanupStatus, 'deleted');
  assert.equal(w.data.pipelineState.notebookUrl, null);
});

test('cleanup never deletes after notebook contents change or an outcome becomes uncertain', async () => {
  const w = await worker();
  w.data.pipelineState = { ...running(), status: 'stopped', step: 'wait_artifacts', notebookId: 'notebook-owned', cleanupAvailable: true };
  w.context.listSources = async () => [];
  w.context.listArtifactStatuses = async () => new Map();
  const check = await w.inspectNotebookCleanup('old');
  w.context.listSources = async () => [{ id: 'new-source', status: 3 }];
  await assert.rejects(w.deleteJobNotebook({ runId: 'old', snapshot: check.snapshot }), /changed after confirmation/);
  w.context.listSources = async () => [];
  w.context.deleteNotebook = async () => { throw Object.assign(new Error('Unknown outcome'), { code: 'TRANSIENT_MUTATION_UNCERTAIN' }); };
  await assert.rejects(w.deleteJobNotebook({ runId: 'old', snapshot: check.snapshot }), /Unknown outcome/);
  assert.equal(w.data.pipelineState.cleanupStatus, 'unknown');
  assert.equal(w.data.pipelineState.notebookUrl, undefined);
});

for (const failure of ['rejected', 'uncertain']) {
  test(`${failure} deletion preserves the notebook link and does not record deletion`, async () => {
    const w = await worker();
    const notebookUrl = 'https://notebook.google.com/notebook/notebook-owned';
    w.data.pipelineState = { ...running(), status: 'error', step: 'error',
      notebookId: 'notebook-owned', notebookUrl, cleanupAvailable: true };
    w.context.listSources = async () => [];
    w.context.listArtifactStatuses = async () => new Map();
    w.context.deleteNotebook = api.deleteNotebook;
    const originalFetch = globalThis.fetch;
    const writes = [];
    api.__testing.resetTokens();
    try {
      globalThis.fetch = async (url, options = {}) => {
        let body = '"SNlM0e":"csrf-token","FdrFJe":"session-id"';
        if (options.method === 'POST') {
          const method = new URL(url).searchParams.get('rpcids');
          writes.push(method);
          if (failure === 'uncertain') throw new TypeError('Connection lost after deletion');
          body = `)]}'\n${JSON.stringify([['wrb.fr', method, null, null, null, [7]]])}`;
        }
        return { ok: true, status: 200, url: 'https://notebook.google.com/',
          headers: new Headers(), async text() { return body; } };
      };
      const check = await w.inspectNotebookCleanup('old');
      await assert.rejects(w.deleteJobNotebook({ runId: 'old', snapshot: check.snapshot }),
        error => error.code === (failure === 'rejected' ? 'RPC_NULL_STATUS' : 'TRANSIENT_MUTATION_UNCERTAIN'));
      assert.deepEqual(writes, [api.__testing.RPCMethod.DELETE_NOTEBOOK]);
      assert.equal(w.data.pipelineState.cleanupStatus, failure === 'rejected' ? 'failed' : 'unknown');
      assert.equal(w.data.pipelineState.notebookDeletedAt, undefined);
      assert.equal(w.data.pipelineState.notebookId, 'notebook-owned');
      assert.equal(w.data.pipelineState.notebookUrl, notebookUrl);
    } finally {
      globalThis.fetch = originalFetch;
      api.__testing.resetTokens();
    }
  });
}

test('boot preserves PDF wait diagnostics and sends only one recovery notification', async () => {
  const job = { ...running(), step: 'wait_pdf_access', pdfWaitReason: 'publisher',
    stepDetail: 'HTTP 403 while downloading source PDF', attentionSince: '2026-09-08T00:00:00Z',
    settings: { notificationEnabled: true } };
  const w = await worker({ initialQueue: { version: 1, paused: true, jobs: [job] } });
  assert.match(w.notifications[0].message, /publisher blocked/);
  await w.reconcilePipelineRuntime();
  assert.equal(w.notifications.length, 1);
  assert.equal(w.data.jobQueue.jobs[0].stepDetail, job.stepDetail);
  assert.equal(w.data.jobQueue.jobs[0].attentionSince, job.attentionSince);
  assert.equal(w.data.jobQueue.jobs[0].notebookId, job.notebookId);
});

test('backend rejects no-artifact starts without creating or claiming a notebook', async () => {
  const w = await worker();
  Object.assign(w.data.userSettings, { generateAudio: false, generateInfographic: false });
  await assert.rejects(w.startPipelineRequest({ pdfUrl: 'https://example.org/paper.pdf' }),
    { code: 'NO_ARTIFACT_SELECTED' });
  assert.equal(w.data.pipelineState.status, 'idle');
});

test('legacy empty tasks complete before timeout without listing artifacts', async () => {
  const w = await worker();
  w.data.pipelineState = { ...running(), stepStartedAt: '2000-01-01T00:00:00Z' };
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(w.data.pipelineState.status, 'completed');
  assert.match(w.data.pipelineState.stepDetail, /Source imported successfully/);
});

test('nonempty all-failed tasks still fail, while partial success completes', async () => {
  for (const tasks of [[{ status: 'failed' }], [{ status: 'completed' }, { status: 'failed' }]]) {
    const w = await worker();
    w.context.listArtifactStatuses = async () => new Map();
    w.data.pipelineState = running(tasks);
    await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
    assert.equal(w.data.pipelineState.status, tasks.length === 1 ? 'error' : 'completed');
  }
});

test('alarm swallows ownership races and preserves the replacement run', async () => {
  for (const step of ['wait_source', 'wait_artifacts']) {
    const w = await worker();
    w.data.pipelineState = { ...running(), step };
    w.hooks.read = key => {
      if (key !== 'jobQueue') return;
      w.hooks.read = null;
      w.data.pipelineState = { ...running(), runId: 'replacement', step };
    };
    await assert.doesNotReject(w.listener({ name: runtime.PIPELINE_ALARM_NAME }));
    assert.equal(w.data.pipelineState.runId, 'replacement');
    assert.equal(w.data.pipelineState.status, 'running');
    assert.ok(w.logs.some(row => row[1].includes('Ignoring stale tick')));
  }
});

test('alarm logs unexpected errors and unlocks for the next tick', async () => {
  const w = await worker();
  w.data.pipelineState = running();
  w.hooks.write = () => { throw new Error('Storage unavailable'); };
  await assert.doesNotReject(w.listener({ name: runtime.PIPELINE_ALARM_NAME }));
  assert.ok(w.logs.some(row => row[0] === 'error' && row[1].includes('wait_artifacts')));
  w.hooks.write = null;
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(w.data.pipelineState.status, 'completed');
});

test('alarm overlap warning remains reachable', async () => {
  const w = await worker();
  w.data.pipelineState = running();
  let release;
  w.hooks.read = key => {
    if (key !== 'jobQueue') return;
    w.hooks.read = null;
    return new Promise(resolve => { release = resolve; });
  };
  const first = w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  while (!release) await Promise.resolve();
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.ok(w.logs.some(row => row[1].includes('skipping overlap')));
  release();
  await first;
});

test('a newly added source is checked before the first poll alarm', async () => {
  const w = await worker();
  installQueueService(w);
  await w.startPipelineRequest({ pdfUrl: 'https://example.org/early.pdf', sourceTitle: 'Early paper' });
  await settleUntil(() => w.data.jobQueue.jobs[0]?.step === 'wait_source');
  const deadline = Date.now() + 8000;
  while (w.data.jobQueue.jobs[0].step === 'wait_source' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.notEqual(w.data.jobQueue.jobs[0].step, 'wait_source');
});

test('alarm cleanup failures are logged rather than lost in an effect result', async () => {
  const w = await worker();
  w.context.chrome.alarms.clear = async () => { throw new Error('Alarm unavailable'); };
  await assert.doesNotReject(w.listener({ name: runtime.PIPELINE_ALARM_NAME }));
  assert.ok(w.logs.some(row => row[0] === 'error' && row[2]?.message === 'Alarm unavailable'));
});

test('settings changed during ingestion stop generation without deleting the imported notebook', async () => {
  const w = await worker();
  w.data.pipelineState = { ...running(), step: 'wait_source', sourceId: 'source' };
  Object.assign(w.data.userSettings, { generateAudio: false, generateInfographic: false });
  w.context.listSources = async () => [{ id: 'source', status: api.SourceStatus.READY }];
  w.context.getNotebookTitle = async () => 'Imported paper';
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(w.data.pipelineState.status, 'error');
  assert.match(w.data.pipelineState.error, /Select at least one artifact/);
  assert.equal(w.data.pipelineState.notebookId, 'notebook');
});

test('uncertain generation preserves inspection guidance and never adopts an unrelated artifact', async () => {
  const w = await worker();
  w.data.userSettings.generateInfographic = false;
  w.data.pipelineState = { ...running(), step: 'wait_source', sourceId: 'source' };
  w.context.listSources = async () => [{ id: 'source', status: api.SourceStatus.READY }];
  w.context.getNotebookTitle = async () => 'Paper';
  let mutations = 0;
  w.context.generateAudio = async () => {
    mutations++;
    throw Object.assign(new Error('Accepted response stalled'), { code: 'TRANSIENT_MUTATION_UNCERTAIN' });
  };
  w.context.listArtifactStatuses = async () => new Map([['unattributable-id', { status: 'completed' }]]);
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(w.data.pipelineState.tasks[0].status, 'uncertain');
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(w.data.pipelineState.status, 'error');
  assert.match(w.data.pipelineState.error, /Uncertain.*Check this notebook/);
  assert.equal(w.data.pipelineState.tasks[0].error, 'Accepted response stalled');
  assert.equal(w.data.pipelineState.tasks[0].taskId, null);
  assert.equal(mutations, 1);
});

for (const failure of ['rejected', 'uncertain']) {
  test(`${failure} mind map update preserves its note ID across polling and restart`, async () => {
    const w = await worker();
    Object.assign(w.data.userSettings, { generateAudio: false, generateInfographic: false, generateMindMap: true });
    const notebookUrl = 'https://notebook.google.com/notebook/notebook';
    w.data.pipelineState = { ...running(), step: 'wait_source', sourceId: 'source', notebookUrl };
    w.context.listSources = async () => [{ id: 'source', status: api.SourceStatus.READY }];
    w.context.getNotebookTitle = async () => 'Paper';
    let mutations = 0;
    w.context.generateMindMap = async () => {
      mutations++;
      throw Object.assign(new Error('Mind map update did not complete'), {
        code: failure === 'rejected' ? 'RPC_NULL_STATUS' : 'TRANSIENT_MUTATION_UNCERTAIN',
        rpcCode: failure === 'rejected' ? 7 : undefined,
        notebookId: 'notebook', noteId: 'partial-mind-map-note',
      });
    };
    w.context.listArtifactStatuses = async () => new Map([
      ['partial-mind-map-note', { taskId: 'partial-mind-map-note', status: 'completed' }],
      ['unrelated-artifact', { taskId: 'unrelated-artifact', status: 'completed' }],
    ]);
    await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
    assert.equal(w.data.pipelineState.tasks[0].status, failure === 'rejected' ? 'failed' : 'uncertain');
    assert.equal(w.data.pipelineState.tasks[0].taskId, null);
    assert.equal(w.data.pipelineState.tasks[0].noteId, 'partial-mind-map-note');
    await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
    assert.equal(w.data.pipelineState.status, 'error');
    assert.equal(w.data.pipelineState.notebookUrl, notebookUrl);
    assert.equal(mutations, 1);
    const restarted = await worker({ initialQueue: w.data.jobQueue });
    assert.equal(restarted.data.pipelineState.tasks[0].taskId, null);
    assert.equal(restarted.data.pipelineState.tasks[0].noteId, 'partial-mind-map-note');
    assert.equal(restarted.data.pipelineState.tasks[0].status, failure === 'rejected' ? 'failed' : 'uncertain');
    assert.equal(restarted.data.pipelineState.notebookUrl, notebookUrl);
  });
}

test('unknown ingestion status does not start generation', async () => {
  const w = await worker();
  w.data.pipelineState = { ...running(), step: 'wait_source', sourceId: 'source' };
  w.context.listSources = async () => [{ id: 'source', status: api.SourceStatus.UNKNOWN }];
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(w.data.pipelineState.step, 'wait_source');
  assert.equal(w.data.pipelineState.tasks.length, 0);
});

async function settleUntil(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(predicate(), 'Worker did not reach expected state');
}

function installQueueService(w) {
  const writes = [];
  w.context.fetchTokens = async () => {};
  w.context.getNotebookUrl = id => `https://notebook.google.com/notebook/${id}`;
  w.context.createNotebook = async title => {
    const id = `notebook-${writes.length}`;
    writes.push({ kind: 'notebook', id, title });
    return { id };
  };
  w.context.addUrlSource = async (id, url) => {
    writes.push({ kind: 'source', id, url });
    return { id: `source-${id}` };
  };
  w.context.listSources = async id => [{ id: `source-${id}`, status: api.SourceStatus.READY }];
  w.context.getNotebookTitle = async id => id;
  for (const [fn, kind] of [['generateAudio', 'audio'], ['generateInfographic', 'infographic']]) {
    w.context[fn] = async (id, ...args) => {
      writes.push({ kind, id, args });
      return { taskId: `artifact-${id}`, status: 'in_progress' };
    };
  }
  w.context.listArtifactStatuses = async id => new Map([[`artifact-${id}`, { status: 'completed' }]]);
  return writes;
}

test('two papers retain settings and ownership while generation overlaps the next preparation', async () => {
  const w = await worker();
  const writes = installQueueService(w);
  Object.assign(w.data.userSettings, { generateInfographic: false, language: 'ko', audioPrompt: 'First prompt' });
  const a = await w.startPipelineRequest({ pdfUrl: 'https://example.org/a.pdf', sourceTitle: 'Paper A' });
  await settleUntil(() => w.data.jobQueue.jobs[0]?.step === 'wait_source');
  Object.assign(w.data.userSettings, { generateAudio: false, generateInfographic: true, language: 'en' });
  const b = await w.startPipelineRequest({ pdfUrl: 'https://example.org/b.pdf', sourceTitle: 'Paper B' });
  assert.equal(w.data.jobQueue.jobs[1].status, 'queued');
  const aJob = () => w.data.jobQueue.jobs.find(job => job.runId === a.runId);
  const bJob = () => w.data.jobQueue.jobs.find(job => job.runId === b.runId);
  await w.tickSourcePoll(aJob());
  await settleUntil(() => bJob().step === 'wait_source');
  assert.equal(aJob().step, 'wait_artifacts');
  assert.equal(aJob().settings.language, 'ko');
  assert.deepEqual(writes.filter(write => ['audio', 'infographic'].includes(write.kind)).map(write => write.kind), ['audio']);
  assert.equal(writes.find(write => write.kind === 'audio').args[1], 'ko');
  assert.equal(writes.find(write => write.kind === 'audio').args[4], 'First prompt');
  await w.tickArtifactPoll(aJob());
  assert.equal(aJob().status, 'completed');
  assert.equal(bJob().step, 'wait_source');
  await w.tickSourcePoll(bJob());
  await w.tickArtifactPoll(bJob());
  assert.equal(bJob().status, 'completed');
  assert.equal(bJob().tasks[0].type, 'infographic');
  assert.equal(writes.filter(write => write.kind === 'notebook').length, 2);
  assert.equal(writes.filter(write => write.kind === 'source').length, 2);
  assert.notEqual(aJob().notebookId, bJob().notebookId);
});

test('an article marked not free downloads its PDF directly instead of a URL import that cannot succeed', async () => {
  const pdf = () => new Response(new TextEncoder().encode('%PDF-1.7\n copy'), { headers: { 'content-type': 'application/pdf' } });
  const cases = [
    { name: 'page marks article not free', paywalled: true, direct: true },
    { name: 'no access declaration', paywalled: false, direct: false },
  ];
  for (const item of cases) {
    const w = await worker();
    const writes = installQueueService(w); const uploads = [];
    w.context.chrome.permissions = { contains: async () => true };
    w.context.fetch = async () => pdf();
    w.context.addFileSource = async (id, filename) => { uploads.push({ id, filename }); return { id: 'uploaded-source' }; };
    await w.startPipelineRequest({ pdfUrl: 'https://journal.example.org/articles/a.pdf', pageUrl: 'https://journal.example.org/articles/a',
      pdfEvidence: 'citation_pdf_url', sourceTitle: 'Paper', paywalled: item.paywalled });
    await settleUntil(() => w.data.jobQueue.jobs[0]?.step === 'wait_source');
    const job = w.data.jobQueue.jobs[0];
    assert.equal(writes.filter(write => write.kind === 'source').length, item.direct ? 0 : 1, item.name);
    assert.equal(uploads.length, item.direct ? 1 : 0, item.name);
    assert.equal(job.importMethod, item.direct ? 'file' : 'url', item.name);
  }
});

test('pause stops new starts, duplicates reuse the saved job, and removing one job preserves others', async () => {
  const w = await worker();
  const writes = installQueueService(w);
  w.data.jobQueue.paused = true;
  const message = { requestId: 'request-a', pdfUrl: 'https://example.org/a.pdf' };
  const [first, repeated] = await Promise.all([w.startPipelineRequest(message), w.startPipelineRequest(message)]);
  assert.equal(first.runId, repeated.runId);
  const b = await w.startPipelineRequest({ pdfUrl: 'https://example.org/b.pdf' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 0);
  await w.stopPipelineRequest(first.runId);
  assert.equal(w.data.jobQueue.jobs.find(job => job.runId === b.runId).status, 'queued');
  w.data.jobQueue.paused = false;
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  await settleUntil(() => w.data.jobQueue.jobs.find(job => job.runId === b.runId).step === 'wait_source');
  assert.equal(writes.filter(write => write.kind === 'notebook').length, 1);
});

test('three monitored notebooks prevent another start until a generation slot is released', async () => {
  const w = await worker();
  const writes = installQueueService(w);
  w.data.jobQueue.jobs = [1,2,3].map(i => ({ ...running([{ taskId: `a-${i}`, status: 'in_progress' }]), runId: `run-${i}`, notebookId: `nb-${i}` }));
  const queued = await w.startPipelineRequest({ pdfUrl: 'https://example.org/next.pdf' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 0);
  await w.stopPipelineRequest('run-1', 'keep');
  await settleUntil(() => w.data.jobQueue.jobs.find(job => job.runId === queued.runId).step === 'wait_source');
  assert.equal(w.data.jobQueue.jobs.find(job => job.runId === 'run-2').status, 'running');
});

test('restart preserves queued jobs and polling IDs but never replays interrupted writes', async () => {
  const w = await worker();
  const writes = installQueueService(w);
  w.data.jobQueue.paused = true;
  await w.startPipelineRequest({ pdfUrl: 'https://example.org/queued.pdf' });
  w.data.jobQueue.jobs.push({ ...running([{ taskId: 'accepted-id', status: 'in_progress' }]), runId: 'accepted' },
    { ...running(), runId: 'uncertain', step: 'generate_artifacts' });
  await w.reconcilePipelineRuntime();
  assert.equal(w.data.jobQueue.jobs[0].status, 'queued');
  assert.equal(w.data.jobQueue.jobs[1].tasks[0].taskId, 'accepted-id');
  assert.equal(w.data.jobQueue.jobs[2].status, 'error');
  assert.match(w.data.jobQueue.jobs[2].error, /avoid duplicate/);
  assert.equal(writes.length, 0);
});

test('queued PDFs are persisted before acknowledgment and removed with only their own job', async () => {
  const w = await worker();
  w.data.jobQueue.paused = true;
  const file = { filename: 'paper.pdf', fileData: btoa('%PDF-1.7\n durable test') };
  const job = await w.startPipelineRequest({}, file);
  const saved = w.files.get(job.runId);
  assert.equal(new TextDecoder().decode(saved.fileData), '%PDF-1.7\n durable test');
  assert.equal(w.data.jobQueue.jobs[0].payloadId, job.runId);
  const repeated = await w.startPipelineRequest({}, file);
  assert.equal(repeated.runId, job.runId);
  await w.stopPipelineRequest(job.runId);
  assert.equal(w.files.size, 0);
  w.data.jobQueue.jobs.push({ ...running(), runId: 'large-saved-file', payloadBytes: jobs.MAX_QUEUED_PDF_BYTES });
  await assert.rejects(w.startPipelineRequest({}, file), /100 MiB/);
});

test('queued PDF data URLs decode correctly and payloads survive permission waits', async () => {
  const w = await worker();
  const raw = '%PDF-1.7\n durable fallback';
  const decoded = w.decodeQueuedPdf(`data:application/pdf;base64,${btoa(raw)}`, 'fallback.pdf');
  assert.equal(new TextDecoder().decode(decoded.fileData), raw);
  assert.equal(w.shouldRetainJobPdf({ step: 'wait_pdf_access' }), true);
  assert.equal(w.shouldRetainJobPdf({ step: 'wait_source' }), false);
});

test('PDF download deadlines end stalled transfers but let slow steady transfers finish', async () => {
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms));
  const steady = await withStallDeadline(async (_signal, touch) => {
    for (let chunk = 0; chunk < 6; chunk += 1) { await tick(20); touch(); }
    return 'complete';
  }, { idleMs: 50, maxMs: 1000 });
  assert.equal(steady, 'complete');
  let aborted = false;
  await assert.rejects(withStallDeadline(async signal => {
    signal.addEventListener('abort', () => { aborted = true; });
    await tick(200);
  }, { idleMs: 50, maxMs: 1000 }), /stalled/);
  assert.equal(aborted, true);
  await assert.rejects(withStallDeadline(async (signal, touch) => {
    while (!signal.aborted) { await tick(10); touch(); }
  }, { idleMs: 50, maxMs: 120 }), /timed out/);
  let watched = 0;
  await assert.rejects(withStallDeadline(() => tick(1000), { idleMs: 500, maxMs: 2000, watchMs: 10,
    watch: () => (++watched >= 3 ? 'cancelled' : null) }), /cancelled/);
});

test('cancelling a job aborts its in-progress PDF download', async () => {
  const w = await worker({ initialQueue: { version: 1, paused: false, jobs: [{ ...running(), step: 'download_pdf' }] } });
  const runId = w.data.jobQueue.jobs[0].runId;
  w.context.chrome.permissions = { contains: async () => true };
  w.context.fetch = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    setTimeout(() => { w.data.jobQueue.jobs[0].status = 'stopping'; }, 50);
  });
  w.context.pdfArgs = ['https://www.nature.com/articles/a.pdf', 'https://www.nature.com/articles/a', runId];
  const started = Date.now();
  await assert.rejects(vm.runInContext('downloadRemotePdfForUpload(...pdfArgs)', w.context), /cancelled/);
  assert.ok(Date.now() - started < 8000);
});

test('boot reconciliation retries after a transient failure and message errors respond', async () => {
  const w = await worker({ failInitialQueueRead: true });
  assert.ok(w.logs.some(row => row[0] === 'error' && row[1].includes('Initial reconciliation failed')));
  const recovered = await sendWorkerMessage(w, { type: 'GET_STATE', runId: 'missing' });
  assert.equal(recovered.status, 'idle');

  w.hooks.read = key => {
    if (key === 'jobQueue') throw new Error('Queue unavailable');
  };
  const stateError = await sendWorkerMessage(w, { type: 'GET_STATE', runId: 'missing' });
  assert.equal(stateError.ok, false);
  assert.equal(stateError.message, 'Queue unavailable');
  w.hooks.read = null;

  w.hooks.write = () => { throw new Error('Storage unavailable'); };
  const detectionError = await sendWorkerMessage(w, { type: 'DETECT_PDF', data: { pageUrl: 'https://example.org/paper.pdf' } },
    { tab: { id: 7, url: 'https://example.org/paper.pdf' } });
  assert.equal(detectionError.ok, false);
  assert.equal(detectionError.message, 'Storage unavailable');
});

test('a paper awaiting PDF access does not block the next paper or let resume steal its slot', async () => {
  const w = await worker();
  installQueueService(w);
  w.data.jobQueue.jobs.push({ ...running(), runId: 'needs-access', step: 'wait_pdf_access',
    importMethod: 'url', fallbackAttempted: true, originalPdfUrl: 'https://example.org/blocked.pdf' });
  const next = await w.startPipelineRequest({ pdfUrl: 'https://example.org/next.pdf' });
  await settleUntil(() => w.data.jobQueue.jobs.find(job => job.runId === next.runId).step === 'wait_source');
  const response = await w.resumePdfFallback({ runId: 'needs-access' });
  assert.equal(response.ok, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.data.jobQueue.jobs.find(job => job.runId === 'needs-access').step, 'queued_pdf');
  assert.equal(w.data.jobQueue.jobs.find(job => job.runId === next.runId).step, 'wait_source');
});

test('a PDF the publisher refuses to the worker is fetched from the open article tab', async () => {
  const pageUrl = 'https://journal.example.org/doi/10.1/abc';
  const pdfUrl = 'https://journal.example.org/doi/pdf/10.1/abc';
  for (const item of [{ name: 'tab still on the article', tabUrl: pageUrl, uploaded: true },
    { name: 'tab navigated away', tabUrl: 'https://journal.example.org/other', uploaded: false }]) {
    const w = await worker();
    installQueueService(w);
    const uploads = []; const scripts = [];
    w.context.addUrlSource = async () => { throw Object.assign(new Error('Rejected'), { code: 'SOURCE_IMPORT_REJECTED' }); };
    w.context.chrome.permissions = { contains: async () => false };
    w.context.fetch = async () => new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/html' } });
    w.context.chrome.tabs.get = async id => ({ id, url: item.tabUrl });
    w.context.chrome.scripting = { executeScript: async options => {
      scripts.push(options);
      return [{ result: { dataUrl: `data:application/pdf;base64,${btoa('%PDF-1.7\n page copy')}`, url: pdfUrl, contentDisposition: 'attachment; filename="abc.pdf"' } }];
    } };
    w.context.addFileSource = async (id, filename, fileData) => { uploads.push({ filename, text: new TextDecoder().decode(fileData) }); return { id: 'uploaded-source' }; };
    await w.startPipelineRequest({ pdfUrl, pageUrl, pageTabId: 7, pdfEvidence: 'citation_pdf_url', sourceTitle: 'Paper' });
    await settleUntil(() => ['wait_source', 'wait_pdf_access'].includes(w.data.jobQueue.jobs[0]?.step) && w.data.jobQueue.jobs[0].fallbackAttempted);
    const job = w.data.jobQueue.jobs[0];
    if (item.uploaded) {
      assert.deepEqual(scripts.filter(script => script.args[4] === 'start').map(script => [script.target.tabId, script.world, script.func.name, script.args[0]]), [[7, 'MAIN', 'fetchPdfInPage', pdfUrl]], item.name);
      assert.deepEqual(uploads, [{ filename: 'abc.pdf', text: '%PDF-1.7\n page copy' }], item.name);
      assert.equal(job.importMethod, 'file', item.name);
    } else {
      assert.equal(scripts.length, 0, item.name);
      assert.equal(job.step, 'wait_pdf_access', item.name);
      assert.equal(job.pdfWaitReason, 'publisher', item.name);
    }
  }
});

test('a page PDF retry keeps the worker error for malformed, oversized or abandoned results', async () => {
  const pageUrl = 'https://journal.example.org/doi/10.1/abc';
  const pdfUrl = 'https://journal.example.org/doi/pdf/10.1/abc';
  const pdfData = `data:application/pdf;base64,${btoa('%PDF-1.7\n page copy')}`;
  const results = [
    { dataUrl: pdfData, contentDisposition: {} },
    { dataUrl: `data:${'x'.repeat(200)};base64,${btoa('%PDF-1.7\n page copy')}` },
    { dataUrl: `${pdfData}!!` },
  ];
  for (const result of [...results, 'never']) {
    const w = await worker({ initialQueue: { version: 1, paused: false, jobs: [{ ...running(), step: 'download_pdf', pageTabId: 7, pageUrl }] } });
    const runId = w.data.jobQueue.jobs[0].runId;
    // Model an active transfer, not a worker restart interrupted by reconciliation.
    w.data.jobQueue.jobs[0].step = 'download_pdf';
    w.context.chrome.permissions = { contains: async () => false };
    w.context.fetch = async () => new Response('Forbidden', { status: 403 });
    w.context.chrome.tabs.get = async id => ({ id, url: pageUrl });
    w.context.chrome.scripting = { executeScript: async () => {
      if (result !== 'never') return [{ result }];
      setTimeout(() => { w.data.jobQueue.jobs[0].status = 'stopping'; }, 50);
      return new Promise(() => {});
    } };
    w.context.pdfArgs = [pdfUrl, pageUrl, runId];
    const download = vm.runInContext('downloadPdfWithPageFallback(...pdfArgs)', w.context);
    if (result === results[0]) assert.equal((await download).filename, 'abc.pdf');
    else await assert.rejects(download, /HTTP 403/);
  }
});

test('queue storage failures do not acknowledge a job or retain its PDF outside the budget', async () => {
  const w = await worker();
  const writes = installQueueService(w);
  w.data.jobQueue.paused = true;
  w.hooks.write = update => {
    if (update.jobQueue?.jobs.length) throw new Error('Storage quota exceeded');
  };
  await assert.rejects(w.startPipelineRequest({}, { filename: 'paper.pdf', fileData: btoa('%PDF-1.7\n') }), /Storage quota/);
  assert.equal(w.data.jobQueue.jobs.length, 0);
  assert.equal(w.files.size, 0);
  assert.equal(writes.length, 0);
});

test('queue capacity rejects a twenty-first unfinished job before any remote writes', async () => {
  const w = await worker();
  const writes = installQueueService(w);
  w.data.jobQueue.paused = true;
  for (let i = 0; i < jobs.MAX_QUEUED_JOBS; i++) {
    await w.startPipelineRequest({ pdfUrl: `https://example.org/${i}.pdf` });
  }
  await assert.rejects(w.startPipelineRequest({ pdfUrl: 'https://example.org/extra.pdf' }), /queue is full/);
  assert.equal(w.data.jobQueue.jobs.length, 20);
  assert.equal(writes.length, 0);
});


function discoveryFailure() {
  return Object.assign(new Error('SESSION_UNAVAILABLE: Gemini Notebook could not be reached. notebook.google.com: service HTTP 503'),
    { code: 'SESSION_UNAVAILABLE', phase: 'auth_discovery' });
}

async function makeHeldQueue(error = discoveryFailure()) {
  const w = await worker();
  const writes = installQueueService(w);
  w.data.userSettings.notificationEnabled = true;
  w.data.jobQueue.paused = true;
  const first = await w.startPipelineRequest({}, { filename: 'saved.pdf', fileData: btoa('%PDF-1.7\n retained bytes') });
  await w.startPipelineRequest({ pdfUrl: 'https://example.org/second.pdf' });
  let attempts = 0;
  w.context.fetchTokens = async () => { attempts++; throw error; };
  await sendWorkerMessage(w, { type: 'PAUSE_QUEUE', paused: false });
  await settleUntil(() => w.notifications.length === 1);
  return { w, writes, first, attempts: () => attempts };
}

test('shared session outage holds all unstarted jobs and PDFs without repeated notifications', async () => {
  const { w, writes, first, attempts } = await makeHeldQueue();
  assert.ok(w.data.jobQueue.serviceBlock.id);
  assert.equal(w.data.jobQueue.serviceBlock.code, 'SESSION_UNAVAILABLE');
  assert.equal(w.data.jobQueue.paused, false);
  assert.ok(w.data.jobQueue.jobs.every(job => job.status === 'queued'));
  assert.equal(w.files.size, 1);
  assert.equal(w.data.jobQueue.jobs[0].payloadId, first.runId);
  for (let i = 0; i < 3; i++) await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(attempts(), 1);
  assert.equal(w.notifications.length, 1);
  assert.equal(writes.length, 0);
  assert.doesNotMatch(w.notifications[0].message, /Sign in/);
});

test('connection hold survives worker restart and resume uploads the retained PDF only once', async () => {
  const { w, first } = await makeHeldQueue();
  const restarted = await worker({ initialQueue: w.data.jobQueue, initialFiles: [...w.files] });
  const writes = installQueueService(restarted);
  let uploads = 0;
  restarted.context.addFileSource = async (id, filename, bytes) => {
    uploads++;
    assert.equal(filename, 'saved.pdf');
    assert.equal(new TextDecoder().decode(bytes), '%PDF-1.7\n retained bytes');
    return { id: 'source-' + id };
  };
  assert.equal(writes.length, 0);
  assert.equal(restarted.files.size, 1);
  const response = await sendWorkerMessage(restarted, { type: 'RESUME_SERVICE', blockId: restarted.data.jobQueue.serviceBlock.id });
  assert.equal(response.ok, true);
  await settleUntil(() => restarted.data.jobQueue.jobs[0].step === 'wait_source' && restarted.files.size === 0);
  assert.equal(restarted.data.jobQueue.jobs[0].runId, first.runId);
  assert.equal(restarted.data.jobQueue.jobs[1].status, 'queued');
  assert.equal(uploads, 1);
  assert.equal(writes.filter(item => item.kind === 'notebook').length, 1);
});

for (const code of ['SESSION_ACCESS_REQUIRED', 'AUTH_REQUIRED']) {
  test(`${code} retains the paper and safe app route through restart until explicit retry`, async () => {
    const error = Object.assign(new Error(`${code}: Connection needs attention.`), {
      code, phase: 'auth_discovery', failures: [
        { host: 'notebook.google.com', kind: 'format' },
        { host: 'notebooklm.google.com', kind: code === 'AUTH_REQUIRED' ? 'signin' : 'access',
          redirectHost: 'untrusted.example', redirectUrl: 'https://untrusted.example/?private=value' },
      ],
    });
    const { w, writes, first, attempts } = await makeHeldQueue(error);
    assert.equal(w.data.jobQueue.serviceBlock.code, code);
    assert.equal(w.data.jobQueue.serviceBlock.sessionAppUrl, 'https://notebooklm.google.com/');
    assert.equal(w.data.jobQueue.jobs[0].connectionError.code, code);
    assert.equal(w.data.jobQueue.jobs[0].status, 'queued');
    assert.equal(w.files.size, 1);
    assert.equal(writes.length, 0);
    assert.doesNotMatch(JSON.stringify(w.data.jobQueue), /untrusted|private=value/);
    for (let i = 0; i < 2; i++) await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
    assert.equal(attempts(), 1);
    assert.equal(w.notifications.length, 1);
    if (code === 'AUTH_REQUIRED') assert.match(w.notifications[0].message, /Sign in/);
    else assert.doesNotMatch(w.notifications[0].message, /Sign in/);

    const restarted = await worker({ initialQueue: w.data.jobQueue, initialFiles: [...w.files] });
    const restartedWrites = installQueueService(restarted);
    let uploads = 0;
    restarted.context.addFileSource = async (id, filename, bytes) => {
      uploads++;
      assert.equal(filename, 'saved.pdf');
      assert.equal(new TextDecoder().decode(bytes), '%PDF-1.7\n retained bytes');
      return { id: 'source-' + id };
    };
    assert.equal(restarted.data.jobQueue.serviceBlock.code, code);
    assert.equal(restarted.data.jobQueue.serviceBlock.sessionAppUrl, 'https://notebooklm.google.com/');
    assert.equal(restartedWrites.length, 0);
    assert.equal(restarted.files.size, 1);
    assert.equal((await sendWorkerMessage(restarted, { type: 'RESUME_SERVICE', blockId: 'stale' })).ok, false);
    assert.equal((await sendWorkerMessage(restarted, { type: 'RESUME_SERVICE', blockId: restarted.data.jobQueue.serviceBlock.id })).ok, true);
    await settleUntil(() => restarted.data.jobQueue.jobs[0].step === 'wait_source' && restarted.files.size === 0);
    assert.equal(restarted.data.jobQueue.jobs[0].runId, first.runId);
    assert.equal(restarted.data.jobQueue.serviceBlock, null);
    assert.equal(uploads, 1);
    assert.equal(restartedWrites.filter(item => item.kind === 'notebook').length, 1);
  });
}

test('stale resume does not clear a newer connection hold and resume preserves user pause', async () => {
  const { w, writes } = await makeHeldQueue();
  w.data.jobQueue.paused = true;
  const id = w.data.jobQueue.serviceBlock.id;
  assert.equal((await sendWorkerMessage(w, { type: 'RESUME_SERVICE', blockId: 'stale' })).ok, false);
  assert.equal(w.data.jobQueue.serviceBlock.id, id);
  assert.equal((await sendWorkerMessage(w, { type: 'RESUME_SERVICE', blockId: id })).ok, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.data.jobQueue.serviceBlock, null);
  assert.equal(w.data.jobQueue.paused, true);
  assert.equal(writes.length, 0);
  assert.equal((await sendWorkerMessage(w, { type: 'RESUME_SERVICE', blockId: id })).ok, false);
});

test('already accepted jobs are monitored while connection discovery holds new starts', async () => {
  const { w, attempts } = await makeHeldQueue();
  w.data.jobQueue.jobs.push({ ...running([{ taskId: 'artifact-notebook-existing', status: 'in_progress' }]),
    runId: 'accepted', notebookId: 'notebook-existing', settings: { notificationEnabled: false } });
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(w.data.jobQueue.jobs.find(job => job.runId === 'accepted').status, 'completed');
  assert.ok(w.data.jobQueue.serviceBlock);
  assert.equal(attempts(), 1);
});

test('session errors after setup and uncertain mutations cannot be requeued by the hold guard', async () => {
  const w = await worker();
  for (const step of ['create_notebook', 'add_source', 'generate_artifacts', 'wait_artifacts']) {
    w.data.pipelineState = { ...running(), step };
    assert.equal(await w.holdForSession('old', discoveryFailure()), false);
    assert.equal(w.data.jobQueue.serviceBlock, undefined);
  }
  const writes = installQueueService(w);
  w.data.jobQueue.jobs = [];
  w.context.createNotebook = async () => { writes.push({ kind: 'uncertain' }); throw Object.assign(new Error('Mutation outcome unknown'), { code: 'TRANSIENT_MUTATION_UNCERTAIN' }); };
  await w.startPipelineRequest({ pdfUrl: 'https://example.org/uncertain.pdf' });
  await settleUntil(() => w.data.jobQueue.jobs[0]?.status === 'error');
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(writes.length, 1);
  assert.equal(w.data.jobQueue.jobs[0].failedStep, 'create_notebook');
  assert.equal(w.data.jobQueue.jobs[0].failure.code, 'TRANSIENT_MUTATION_UNCERTAIN');
});

test('paper-specific import errors do not hold the next queued paper', async () => {
  const w = await worker();
  installQueueService(w);
  w.data.jobQueue.paused = true;
  await w.startPipelineRequest({ pdfUrl: 'https://example.org/first.pdf' });
  await w.startPipelineRequest({ pdfUrl: 'https://example.org/next.pdf' });
  let imports = 0;
  w.context.addUrlSource = async () => { if (++imports === 1) throw new Error('Paper unavailable'); return { id: 'next-source' }; };
  await sendWorkerMessage(w, { type: 'PAUSE_QUEUE', paused: false });
  await settleUntil(() => w.data.jobQueue.jobs[1].step === 'wait_source');
  assert.equal(w.data.jobQueue.jobs[0].status, 'error');
  assert.equal(w.data.jobQueue.jobs[0].failedStep, 'add_source');
  assert.equal(w.data.jobQueue.serviceBlock, undefined);
  assert.equal(imports, 2);
});

test('error notifications preserve the failed stage and open that job after restart or history clearing', async () => {
  const w = await worker();
  w.data.userSettings.notificationEnabled = true;
  w.data.pipelineState = { ...running([{ type: 'audio', status: 'completed' }]), sourceTitle: 'Named paper' };
  await w.failPipeline('old', Object.assign(new Error('Polling failed'), { code: 'READ_FAILED' }));
  assert.equal(w.data.pipelineState.failedStep, 'wait_artifacts');
  assert.equal(w.data.pipelineState.tasks[0].status, 'completed');
  assert.equal(w.data.pipelineState.failure.code, 'READ_FAILED');
  assert.match(w.notifications[0].message, /^Named paper/);
  const restarted = await worker({ initialQueue: w.data.jobQueue, initialTargets: w.data.notificationTargets });
  restarted.data.jobQueue.jobs = [];
  await restarted.notificationEvents.clicked('pipeline-error:old');
  assert.deepEqual(restarted.opened, ['chrome-extension://scholarrelay-test/popup.html?runId=old']);
});

test('notification routing rejects unsafe targets and preserves valid completion navigation', async () => {
  const w = await worker();
  for (const url of ['javascript:alert(1)', 'https://example.org/notebook/id',
    'https://notebook.google.com.evil.test/notebook/id', 'https://user:pass@notebook.google.com/notebook/id',
    'chrome-extension://other-extension/popup.html']) assert.equal(w.safeNotificationTarget(url), null);
  w.data.notificationTargets['pipeline-complete:one'] = { notebookUrl: 'javascript:alert(1)' };
  await w.notificationEvents.clicked('pipeline-complete:one');
  assert.equal(w.opened.length, 0);
  w.data.notificationTargets['pipeline-complete:two'] = { notebookUrl: 'https://notebook.google.com/notebook/accepted-id' };
  await w.notificationEvents.clicked('pipeline-complete:two');
  assert.deepEqual(w.opened, ['https://notebook.google.com/notebook/accepted-id']);
  await w.notificationEvents.clicked('pipeline-error:missing');
  assert.equal(w.opened.at(-1), 'chrome-extension://scholarrelay-test/popup.html?runId=missing');
});

test('cancel during creation persists intent and deletes the late notebook once', async () => {
  const w = await worker();
  let resolveCreate;
  let deleted = 0;
  w.context.fetchTokens = async () => ({});
  w.context.createNotebook = () => new Promise(resolve => { resolveCreate = resolve; });
  w.context.getNotebookUrl = id => 'https://notebook.google.com/notebook/' + id;
  w.context.deleteNotebook = async id => { assert.equal(id, 'late'); deleted++; };
  const request = await w.startPipelineRequest({ pdfUrl: 'https://example.org/a.pdf' });
  await settleUntil(() => !!resolveCreate);
  assert.equal((await w.stopPipelineRequest(request.runId)).code, 'CANCEL_CHOICE_REQUIRED');
  await w.stopPipelineRequest(request.runId, 'delete');
  assert.equal(w.data.jobQueue.jobs[0].status, 'stopping');
  await w.stopPipelineRequest(request.runId, 'delete');
  assert.equal(deleted, 0);
  resolveCreate({ id: 'late' });
  await settleUntil(() => w.data.jobQueue.jobs[0].cleanupStatus === 'deleted');
  assert.equal(deleted, 1);
  assert.equal(w.data.jobQueue.jobs[0].notebookId, 'late');
});

test('explicit failed-job cleanup allows partial successes and never replays uncertain deletion', async () => {
  const w = await worker();
  w.data.pipelineState = { ...running([{ taskId: 'useful', status: 'completed' }]), status: 'error' };
  let deletes = 0;
  w.context.deleteNotebook = async () => { deletes++; throw new Error('Unknown result'); };
  await assert.rejects(vm.runInContext("deleteCancelledNotebook('old')", w.context), /Unknown result/);
  const second = await vm.runInContext("deleteCancelledNotebook('old')", w.context);
  assert.equal(second.ok, false);
  assert.equal(deletes, 1);
  assert.equal(w.data.pipelineState.cleanupStatus, 'unknown');
});

test('restart preserves unknown creation identity without creating or deleting another notebook', async () => {
  const w = await worker({ initialQueue: { version: 1, paused: true, jobs: [{ runId: 'cancelled', status: 'stopping', step: 'create_notebook', cancelledStep: 'create_notebook', cancelIntent: 'delete' }] } });
  assert.equal(w.data.jobQueue.jobs[0].status, 'stopped');
  assert.equal(w.data.jobQueue.jobs[0].cleanupStatus, 'unknown');
});

test('cancelling an accepted source request keeps its notebook and prevents generation', async () => {
  const w = await worker();
  installQueueService(w);
  let finishSource;
  w.context.addUrlSource = () => new Promise(resolve => { finishSource = resolve; });
  const request = await w.startPipelineRequest({ pdfUrl: 'https://example.org/a.pdf' });
  await settleUntil(() => !!finishSource);
  await w.stopPipelineRequest(request.runId, 'keep');
  finishSource({ id: 'accepted-source' });
  await settleUntil(() => w.data.jobQueue.jobs[0].status === 'stopped');
  assert.ok(w.data.jobQueue.jobs[0].notebookId);
  assert.equal(w.data.jobQueue.jobs[0].tasks.length, 0);
});

test('cancelling during artifact generation prevents the next artifact request', async () => {
  const w = await worker();
  const writes = installQueueService(w);
  const request = await w.startPipelineRequest({ pdfUrl: 'https://example.org/a.pdf' });
  await settleUntil(() => w.data.jobQueue.jobs[0].step === 'wait_source');
  let finishAudio;
  w.context.generateAudio = () => new Promise(resolve => { finishAudio = resolve; });
  const poll = w.tickSourcePoll(w.data.jobQueue.jobs[0]);
  await settleUntil(() => !!finishAudio);
  await w.stopPipelineRequest(request.runId, 'keep');
  finishAudio({ taskId: 'accepted-audio', status: 'in_progress' });
  await poll;
  assert.equal(w.data.jobQueue.jobs[0].status, 'stopped');
  assert.equal(writes.filter(item => item.kind === 'infographic').length, 0);
});

for (const httpStatus of [401, 403]) {
  test(`cancellation during HTTP ${httpStatus} credential refresh never repeats generation`, async () => {
    const w = await worker();
    const serviceWrites = installQueueService(w);
    const request = await w.startPipelineRequest({ pdfUrl: 'https://example.org/a.pdf' });
    const job = () => w.data.jobQueue.jobs.find(item => item.runId === request.runId);
    await settleUntil(() => job().step === 'wait_source');
    const notebookId = job().notebookId;
    const notebookUrl = job().notebookUrl;
    w.context.generateAudio = api.generateAudio;
    const originalFetch = globalThis.fetch;
    const mutationPosts = [];
    let homepages = 0;
    let releaseRefresh;
    const tokenResponse = () => ({ ok: true, status: 200, url: 'https://notebook.google.com/',
      headers: new Headers(), async text() { return '"SNlM0e":"csrf-token","FdrFJe":"session-id"'; } });
    api.__testing.resetTokens();
    try {
      globalThis.fetch = async (url, options = {}) => {
        if (options.method === 'POST') {
          mutationPosts.push(new URL(url).searchParams.get('rpcids'));
          return { ok: false, status: httpStatus, statusText: 'Auth rejected', headers: new Headers() };
        }
        homepages++;
        if (homepages === 1) return tokenResponse();
        return new Promise(resolve => { releaseRefresh = () => resolve(tokenResponse()); });
      };
      const poll = w.tickSourcePoll(job());
      await settleUntil(() => !!releaseRefresh);
      await w.stopPipelineRequest(request.runId, 'keep');
      assert.equal(job().status, 'stopping');
      releaseRefresh();
      await poll;
      assert.equal(job().status, 'stopped');
      assert.equal(job().notebookId, notebookId);
      assert.equal(job().notebookUrl, notebookUrl);
      assert.equal(homepages, 2);
      assert.deepEqual(mutationPosts, [api.__testing.RPCMethod.CREATE_ARTIFACT]);
      assert.equal(serviceWrites.filter(item => item.kind === 'infographic').length, 0);
    } finally {
      releaseRefresh?.();
      globalThis.fetch = originalFetch;
      api.__testing.resetTokens();
    }
  });
}

test('combined notebook imports only selected sources and generates once with every ready ID', async () => {
  const w = await worker();
  const writes = installQueueService(w);
  let index = 0;
  w.context.addUrlSource = async (id, url) => { const sourceId = 'source-' + (++index); writes.push({ kind: 'source', id, url, sourceId }); return { id: sourceId }; };
  w.context.listSources = async () => writes.filter(x => x.kind === 'source').map(x => ({ id: x.sourceId, status: api.SourceStatus.READY }));
  const urls = ['https://arxiv.org/pdf/2508.04086','https://arxiv.org/pdf/2406.07496','https://research.google/blog/example'];
  const request = await w.startPipelineRequest({ notebookTitle: 'Combined', sources: urls.map((pdfUrl, i) => ({ pdfUrl, sourceType: i === 2 ? 'webpage' : 'pdf' })) });
  const job = () => w.data.jobQueue.jobs.find(j => j.runId === request.runId);
  await settleUntil(() => job().step === 'wait_source');
  await w.tickSourcePoll(job());
  assert.equal(writes.filter(x => x.kind === 'audio').length, 0);
  await w.tickSourcePoll(job());
  assert.equal(writes.filter(x => x.kind === 'audio').length, 0);
  await w.tickSourcePoll(job());
  assert.equal(writes.filter(x => x.kind === 'notebook').length, 1);
  assert.deepEqual(writes.filter(x => x.kind === 'source').map(x => x.url), urls);
  const audio = writes.find(x => x.kind === 'audio');
  assert.deepEqual(Array.from(audio.args[0]), ['source-1','source-2','source-3']);
  assert.equal(job().step, 'wait_artifacts');
});

test('combined source timeout waits for explicit exclusion before generating', async () => {
  const w = await worker();
  const writes = installQueueService(w);
  w.context.addUrlSource = async (id, url) => { const sourceId = 's-' + writes.length; writes.push({kind:'source',sourceId}); return { id: sourceId }; };
  w.context.listSources = async () => writes.filter(x=>x.kind==='source').map(x=>({id:x.sourceId,status:api.SourceStatus.READY}));
  const result = await w.startPipelineRequest({ sources: [{pdfUrl:'https://example.org/a.pdf'}, {pdfUrl:'https://example.org/b.pdf'}] });
  const job=()=>w.data.jobQueue.jobs.find(j=>j.runId===result.runId);
  await settleUntil(()=>job().step==='wait_source');
  await w.tickSourcePoll(job());
  await w.failPipeline(result.runId,'Source processing timed out');
  assert.equal(job().step,'wait_source_choice');
  assert.equal(writes.filter(x=>x.kind==='audio').length,0);
  w.context.continueRunId=result.runId;
  await vm.runInContext('continueCombinedSources(continueRunId)',w.context);
  assert.equal(job().step,'wait_artifacts');
  assert.equal(job().sources[1].status,'skipped');
  assert.equal(writes.find(x=>x.kind==='audio').args[0].length,1);
});

test('title lookups require permission and bound concurrency and streamed response bytes', async () => {
  const w=await worker(); let granted=false, active=0, peak=0, cancelled=0, reads=0;
  w.context.chrome.permissions={contains:async()=>granted};
  w.context.fetch=async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>setImmediate(r));let n=0;return {ok:true,body:{getReader:()=>({read:async()=>{reads++;return {done:false,value:new TextEncoder().encode(n++===0?'<meta name="citation_title" content="Paper title">'+' '.repeat(300000):' '.repeat(300000))}},cancel:async()=>{cancelled++;active--}})}}};
  const ids=['2508.04086','2406.07496','2503.19786'];w.context.titleIds=ids;
  assert.deepEqual(Object.keys(await vm.runInContext('paperTitles(titleIds)',w.context)),[]);
  granted=true; const result=await vm.runInContext('paperTitles(titleIds)',w.context);
  assert.equal(Object.keys(result).length,3);assert.equal(peak,2);assert.equal(cancelled,3);assert.equal(reads,6);
});

test('cancelling an accepted local upload waits before releasing saved bytes', async () => {
  const w=await worker();installQueueService(w);let finishUpload;
  w.context.addFileSource=()=>new Promise(resolve=>{finishUpload=resolve});
  const result=await w.startPipelineRequest({}, {filename:'paper.pdf',fileData:btoa('%PDF-1.7\n retained bytes')});
  await settleUntil(()=>!!finishUpload);
  await w.stopPipelineRequest(result.runId,'keep');
  assert.equal(w.files.size,1);
  finishUpload({id:'accepted-file'});
  await settleUntil(()=>w.data.jobQueue.jobs[0].status==='stopped' && w.files.size===0);
});

function pageRecoveryJob() {
  return {runId:'recovery',status:'error',step:'error',failedStep:'add_source',notebookId:'notebook',notebookUrl:'https://notebook.google.com/notebook/notebook',
    sourceType:'webpage',pageTabId:7,importMethod:'url',pdfUrl:'https://example.org/article',pageUrl:'https://example.org/article',
    pageTextFailure:{sourceId:'failed-source',url:'https://example.org/article',rpcCode:9,diagnostic:1},settings:{generateAudio:true,notificationEnabled:false}};
}
async function recoveryWorker(job=pageRecoveryJob()) {
  const w=await worker({initialQueue:{version:1,paused:false,jobs:[job]}});
  w.context.chrome.tabs.get=async()=>({id:7,url:job.pdfUrl});
  w.context.chrome.permissions={contains:async()=>true};
  w.context.chrome.scripting={executeScript:async()=>[{result:{content:'Article text',title:'Article'}}]};
  w.context.listSources=async()=>[{id:'failed-source',url:job.pdfUrl,status:3,experimentalFailureCode:1}];
  w.context.addTextSource=async()=>({id:'replacement-source'});
  return w;
}
test('page recovery requires consent before reads or extraction and persists its claim before upload',async()=>{
  const w=await recoveryWorker();let reads=0,uploads=0;
  w.context.chrome.scripting.executeScript=async()=>{reads++;assert.equal(w.data.jobQueue.jobs[0].pageTextClaimed,true);return[{result:{content:'text',title:'Article'}}];};
  w.context.addTextSource=async()=>{uploads++;assert.equal(w.data.jobQueue.jobs[0].pageTextUploadStarted,true);return{id:'replacement'};};
  assert.equal((await sendWorkerMessage(w,{type:'RECOVER_PAGE_TEXT',runId:'recovery',tabId:7,confirmed:false})).ok,false);
  assert.equal(reads,0);
  assert.equal((await sendWorkerMessage(w,{type:'RECOVER_PAGE_TEXT',runId:'recovery',tabId:7,confirmed:true})).ok,true);
  assert.equal(uploads,1);assert.equal(w.data.jobQueue.jobs[0].step,'wait_source');assert.equal(w.data.jobQueue.jobs[0].failedUrlSourceId,'failed-source');
  assert.equal((await sendWorkerMessage(w,{type:'RECOVER_PAGE_TEXT',runId:'recovery',tabId:7,confirmed:true})).ok,false);
});
test('uncertain page upload cannot replay after worker reload',async()=>{
  const w=await recoveryWorker();w.context.addTextSource=async()=>{throw Object.assign(new Error('Uncertain'),{code:'TRANSIENT_MUTATION_UNCERTAIN'});};
  await sendWorkerMessage(w,{type:'RECOVER_PAGE_TEXT',runId:'recovery',tabId:7,confirmed:true});
  assert.equal(w.data.jobQueue.jobs[0].status,'error');
  const restored=await worker({initialQueue:w.data.jobQueue});
  assert.equal((await sendWorkerMessage(restored,{type:'RECOVER_PAGE_TEXT',runId:'recovery',tabId:7,confirmed:true})).ok,false);
});
test('cancelling an in-flight text import retains the returned source without starting generation',async()=>{
  const w=await recoveryWorker();let finish;
  w.context.addTextSource=()=>new Promise(resolve=>{finish=resolve;});
  const pending=sendWorkerMessage(w,{type:'RECOVER_PAGE_TEXT',runId:'recovery',tabId:7,confirmed:true});
  await settleUntil(()=>!!finish);await w.stopPipelineRequest('recovery','keep');
  finish({id:'late-source'});await pending;
  assert.equal(w.data.jobQueue.jobs[0].status,'stopped');assert.equal(w.data.jobQueue.jobs[0].replacementSourceId,'late-source');
});
test('setup wait persists across worker reload and cannot extend its original deadline',async()=>{
  const job={...pageRecoveryJob(),status:'running',step:'wait_read',retryAt:Date.now()+120000,retryDeadline:Date.now()+180000};
  const w=await worker({initialQueue:{version:1,paused:true,jobs:[job]}});
  await w.listener({name:runtime.PIPELINE_ALARM_NAME});
  assert.equal(w.data.jobQueue.jobs[0].step,'wait_read');assert.equal(w.data.jobQueue.jobs[0].retryDeadline,job.retryDeadline);
  await w.stopPipelineRequest(job.runId,'keep');assert.equal(w.data.jobQueue.jobs[0].status,'stopped');
});
test('a cooldown never extends source or artifact stage deadlines',async()=>{
  for(const [step,minutes] of [['wait_source',10],['wait_artifacts',20]]){
    const job={...running([{type:'audio',taskId:'task',status:'in_progress'}]),step,stepStartedAt:new Date(Date.now()-(minutes+1)*60000).toISOString()};
    const w=await worker({initialQueue:{version:1,paused:true,jobs:[job]}});
    await w.listener({name:runtime.PIPELINE_ALARM_NAME});assert.equal(w.data.jobQueue.jobs[0].status,'error');assert.match(w.data.jobQueue.jobs[0].error,/timed out/);
  }
});

test('page recovery cannot bypass paused, blocked or occupied preparation slots',async()=>{
  for(const blocked of ['paused','serviceBlock','preparing','generating']){
    const w=await recoveryWorker();let extracts=0;
    w.context.chrome.scripting.executeScript=async()=>{extracts++;return[];};
    if(blocked==='paused')w.data.jobQueue.paused=true;
    if(blocked==='serviceBlock')w.data.jobQueue.serviceBlock={id:'hold'};
    if(blocked==='preparing')w.data.jobQueue.jobs.push({...running(),step:'wait_source'});
    if(blocked==='generating')w.data.jobQueue.jobs.push(...[1,2,3].map(n=>({...running(),runId:'other-'+n})));
    assert.equal((await sendWorkerMessage(w,{type:'RECOVER_PAGE_TEXT',runId:'recovery',tabId:7,confirmed:true})).ok,false);
    assert.equal(extracts,0);assert.equal(w.data.jobQueue.jobs[0].pageTextClaimed,undefined);
  }
});

test('page recovery never extracts after permission denial or page navigation',async()=>{
  for(const denied of [true,false]){
    const w=await recoveryWorker();let extracts=0;
    w.context.chrome.scripting.executeScript=async()=>{extracts++;return[];};
    if(denied)w.context.chrome.permissions.contains=async()=>false;
    else w.context.chrome.tabs.get=async()=>({id:7,url:'https://example.org/changed'});
    assert.equal((await sendWorkerMessage(w,{type:'RECOVER_PAGE_TEXT',runId:'recovery',tabId:7,confirmed:true})).ok,false);
    assert.equal(extracts,0);assert.equal(w.data.jobQueue.jobs[0].pageTextClaimed,undefined);
  }
});

test('failure reset hints require an unexpired post-failure snapshot and matching insufficient action',async()=>{
  const w=await recoveryWorker();const now=Date.now();
  w.context.hintJob={...pageRecoveryJob(),tasks:[{type:'audio',status:'failed',code:'RATE_LIMITED',failedAt:new Date(now).toISOString()}]};
  const snapshot={startedAt:now,capturedAt:now,expiresAt:now+60000,windows:[{code:1,used:100,resetsAt:now+60000},{code:2,used:20,resetsAt:now+120000}],actions:[{code:1,sufficient:false}]};
  for(const [change,expected] of [[{},now+60000],[{startedAt:now-1},null],[{expiresAt:now-1},null],[{actions:[{code:1,sufficient:true}]},null],[{actions:[{code:2,sufficient:false}]},null]]){
    w.context.hintSnapshot={...snapshot,...change};
    const hint=vm.runInContext("failureUsage.set('recovery',hintSnapshot); withUsageHints(hintJob)",w.context);
    assert.equal(hint.usageResetAt,expected);
    assert.equal(w.data.jobQueue.jobs[0].usageResetAt,undefined);
  }
});

test('initial scheduled acceptance persists without enabling a deferred request setting', async () => {
  const w = await worker();
  const writes = installQueueService(w);
  Object.assign(w.data.userSettings, { generateInfographic: false });
  w.context.generateAudio = async (...args) => {
    writes.push({ kind: 'audio', args });
    return { taskId: 'scheduled-audio', status: 'scheduled' };
  };
  const started = await w.startPipelineRequest({ pdfUrl: 'https://example.org/scheduled.pdf' });
  await settleUntil(() => w.data.jobQueue.jobs[0].step === 'wait_source');
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  const job = w.data.jobQueue.jobs.find(item => item.runId === started.runId);
  assert.equal(job.tasks[0].status, 'scheduled');
  assert.equal(job.scheduledObserved, true);
  assert.equal(job.status, 'running');
  assert.equal(writes.filter(item => item.kind === 'audio').length, 1);
  assert.equal(writes.find(item => item.kind === 'audio').args[6].later, false);
  assert.equal(job.generateLater, false);
  assert.equal(w.data.userSettings.generateLater, undefined);
});

test('scheduled lifecycle survives missing listings and restart, then completes or fails normally', async () => {
  for (const terminal of ['completed', 'failed']) {
    let w = await worker();
    w.data.pipelineState = running([{ type: 'audio', taskId: 'audio', status: 'in_progress' }]);
    const observed = status => new Map([['audio', { taskId: 'audio', status }]]);
    w.context.listArtifactStatuses = async () => observed('scheduled');
    await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
    assert.equal(w.data.pipelineState.tasks[0].status, 'scheduled');
    assert.equal(w.data.pipelineState.scheduledObserved, true);
    w = await worker({ initialQueue: w.data.jobQueue });
    for (const rows of [new Map(), observed('unknown'), new Map([['audio', { taskId: 'another', status: 'completed' }]])]) {
      w.context.listArtifactStatuses = async () => rows;
      await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
      assert.equal(w.data.pipelineState.status, 'running');
      assert.equal(w.data.pipelineState.tasks[0].status, 'scheduled');
    }
    for (const status of ['pending', 'in_progress', terminal]) {
      w.context.listArtifactStatuses = async () => observed(status);
      await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
      assert.equal(w.data.pipelineState.tasks[0].status, status);
      assert.equal(w.data.pipelineState.scheduledObserved, true);
      assert.equal(w.data.pipelineState.status, status === 'completed' ? 'completed' : status === 'failed' ? 'error' : 'running');
    }
  }
});

test('unknown persisted task states and scheduled siblings never count as locally settled', async () => {
  for (const status of ['scheduled', 'unknown', 'future_status']) {
    const w = await worker();
    w.data.pipelineState = running([{ type: 'audio', taskId: 'audio', status }, { type: 'report', taskId: 'report', status: 'completed' }]);
    w.context.listArtifactStatuses = async () => new Map();
    await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
    assert.equal(w.data.pipelineState.status, 'running');
    assert.equal(w.data.pipelineState.tasks[0].status, status);
    assert.equal(w.notifications.length, 0);
  }
});

test('deferred observation ends as a persistent handoff without failure, success, replay or another poll', async () => {
  for (const taskStatus of ['scheduled', 'in_progress']) {
    const job = { ...running([{ type: 'audio', taskId: 'audio', status: taskStatus }]), scheduledObserved: true,
      notebookUrl: 'https://notebook.google.com/notebook/notebook',
      stepStartedAt: new Date(Date.now() - 21 * 60000).toISOString() };
    const w = await worker({ initialQueue: { version: 1, paused: false, jobs: [job] } });
    await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
    assert.equal(w.data.pipelineState.status, 'handed_off');
    assert.equal(w.data.pipelineState.tasks[0].taskId, 'audio');
    assert.equal(w.data.pipelineState.notebookUrl, job.notebookUrl);
    assert.ok(w.data.pipelineState.handedOffAt);
    assert.equal(w.data.pipelineState.completedAt, undefined);
    assert.equal(w.data.pipelineState.error, undefined);
    assert.equal(w.notifications.length, 0);
    const restarted = await worker({ initialQueue: w.data.jobQueue });
    await restarted.listener({ name: runtime.PIPELINE_ALARM_NAME });
    const cleared = await sendWorkerMessage(restarted, { type: 'RESET_STATE' });
    assert.equal(cleared.ok, true);
    assert.equal(restarted.data.pipelineState.status, 'handed_off');
    assert.equal(restarted.data.pipelineState.tasks[0].taskId, 'audio');
    assert.equal(restarted.logs.some(row => String(row).includes('Unexpected service call')), false);
  }
});

test('scheduled handoff releases a generation slot while immediate timeout behavior stays unchanged', async () => {
  const w = await worker();
  const writes = installQueueService(w);
  w.context.listArtifactStatuses = async () => new Map();
  w.data.jobQueue.jobs = [1, 2, 3].map(i => ({ ...running([{ taskId: `audio-${i}`, status: i === 1 ? 'scheduled' : 'in_progress' }]),
    runId: `run-${i}`, notebookId: `nb-${i}` }));
  const queued = await w.startPipelineRequest({ pdfUrl: 'https://example.org/after-scheduled.pdf' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 0);
  w.data.jobQueue.jobs[0].stepStartedAt = new Date(Date.now() - 21 * 60000).toISOString();
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  await settleUntil(() => w.data.jobQueue.jobs.find(job => job.runId === queued.runId).step === 'wait_source');
  assert.equal(w.data.jobQueue.jobs.find(job => job.runId === 'run-1').status, 'handed_off');
  assert.equal(writes.filter(item => item.kind === 'notebook').length, 1);
  const immediate = await worker();
  immediate.data.pipelineState = { ...running([{ taskId: 'immediate', status: 'in_progress' }]),
    stepStartedAt: new Date(Date.now() - 21 * 60000).toISOString() };
  await immediate.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(immediate.data.pipelineState.status, 'error');
  assert.match(immediate.data.pipelineState.error, /timed out after 20 minutes/);
});

test('scheduled work blocks unused-notebook cleanup and still permits an explicit keep cancellation', async () => {
  const w = await worker();
  w.data.pipelineState = { ...running([{ taskId: 'audio', status: 'scheduled' }]), status: 'error' };
  w.context.listSources = async () => [];
  w.context.listArtifactStatuses = async () => new Map([['audio', { taskId: 'audio', status: 'scheduled' }]]);
  await assert.rejects(w.inspectNotebookCleanup('old'), /completed or possibly active work/);
  w.data.pipelineState = running([{ taskId: 'audio', status: 'scheduled' }]);
  await w.stopPipelineRequest('old', 'keep');
  assert.equal(w.data.pipelineState.status, 'stopped');
  assert.equal(w.data.pipelineState.tasks[0].taskId, 'audio');
});

test('restart after a scheduled final read preserves terminal evidence beyond the local deadline', async () => {
  for (const status of ['completed', 'failed']) {
    const job = { ...running([{ type: 'audio', taskId: 'audio', status }]), scheduledObserved: true,
      stepStartedAt: new Date(Date.now() - 21 * 60000).toISOString() };
    const w = await worker({ initialQueue: { version: 1, paused: false, jobs: [job] } });
    await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
    assert.equal(w.data.pipelineState.status, status === 'completed' ? 'completed' : 'error');
    assert.doesNotMatch(w.data.pipelineState.error || '', /timed out/);
    assert.equal(w.data.pipelineState.handedOffAt, undefined);
  }
});

test('scheduled history with completed and uncertain requests retains checking guidance at deadline', async () => {
  const job = { ...running([{ taskId: 'audio', status: 'completed' }, { taskId: null, status: 'uncertain' }]),
    scheduledObserved: true, stepStartedAt: new Date(Date.now() - 21 * 60000).toISOString() };
  const w = await worker({ initialQueue: { version: 1, paused: false, jobs: [job] } });
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(w.data.pipelineState.status, 'error');
  assert.match(w.data.pipelineState.error, /Uncertain artifact generation/);
  assert.doesNotMatch(w.data.pipelineState.error, /timed out/);
  assert.equal(w.data.pipelineState.tasks[1].status, 'uncertain');
});

const fallbackUrl = 'https://example.org/article';
const fallbackText = { kind: 'text', title: 'Article', content: 'Page text from browser tab\n' + fallbackUrl };
async function pageFallbackWorker(step, extra = {}) {
  const job = { ...running(), runId: 'fallback', step, sourceType: 'webpage', importMethod: 'url', pdfUrl: fallbackUrl, pageUrl: fallbackUrl,
    pageTextFallback: true, payloadId: 'fallback', payloadBytes: 40, settings: { generateAudio: true, notificationEnabled: false }, ...extra };
  const w = await worker();
  w.data.jobQueue = { version: 1, paused: false, jobs: [job] };
  w.files.set('fallback', structuredClone(fallbackText));
  w.uploads = [];
  w.context.listSources = async () => [];
  w.context.addTextSource = async (...args) => { w.uploads.push(args); return { id: 'text-source' }; };
  return w;
}

test('uncertain URL mutations with no matching source never create replacement text', async () => {
  for (const code of ['TRANSIENT_MUTATION_UNCERTAIN', 'AUTH_MUTATION_UNCERTAIN', undefined]) {
    const w = await pageFallbackWorker('add_source');
    await w.failPipeline('fallback', Object.assign(new Error('Response unavailable'), { code }), 'notebook');
    assert.equal(w.uploads.length, 0);
    assert.equal(w.data.jobQueue.jobs[0].status, 'error');
    assert.equal(w.files.size, 0);
  }
});

test('source timeout reconciles ready work and never replaces missing or processing work', async () => {
  for (const status of [api.SourceStatus.READY, api.SourceStatus.PROCESSING, null]) {
    const w = await pageFallbackWorker('wait_source', { sourceId: 'url-source', stepStartedAt: new Date(Date.now() - 601000).toISOString() });
    w.context.listSources = async () => status === null ? [] : [{ id: 'url-source', url: fallbackUrl, status }];
    w.context.getNotebookTitle = async () => 'Article';
    w.context.generateAudio = async () => ({ taskId: 'audio', status: 'in_progress' });
    await w.tickSourcePoll(structuredClone(w.data.jobQueue.jobs[0]));
    assert.equal(w.uploads.length, 0);
    assert.equal(w.data.jobQueue.jobs[0].step, status === api.SourceStatus.READY ? 'wait_artifacts' : 'error');
  }
});

test('early source checks ignore unrelated jobs and stale source identities', async () => {
  const w = await worker();
  const callbacks = [];
  w.context.setTimeout = callback => { callbacks.push(callback); return { unref() {} }; };
  const waiting = { ...running(), runId: 'source-job', step: 'wait_source', sourceId: 'source-a' };
  w.data.jobQueue = { version: 1, paused: true, jobs: [waiting, { ...running(), runId: 'artifact-job' }] };
  const polled = [];
  w.context.tickSourcePoll = async state => polled.push(state.runId);
  w.context.tickArtifactPoll = async () => assert.fail('Unrelated artifact was polled');
  w.context.waiting = structuredClone(waiting);
  vm.runInContext('checkSourceSoon(waiting)', w.context);
  await callbacks[0]();
  assert.deepEqual(polled, ['source-job']);
  w.data.jobQueue.jobs[0].sourceId = 'source-b';
  await callbacks[1]();
  assert.deepEqual(polled, ['source-job']);
});

test('cancelled downloads and non-access failures never start a page retry', async () => {
  for (const message of ['The PDF download was cancelled.', 'PDF exceeds size limit', 'HTTP 403 while downloading source PDF']) {
    const pageUrl = 'https://journal.example.org/article';
    const w = await worker({ initialQueue: { version: 1, paused: false, jobs: [{ ...running(), step: 'download_pdf', pageTabId: 7, pageUrl }] } });
    w.context.chrome.permissions = { contains: async () => false };
    w.context.fetch = async () => { w.data.jobQueue.jobs[0].status = 'stopping'; throw new Error(message); };
    w.context.chrome.tabs.get = async id => ({ id, url: pageUrl });
    w.context.chrome.scripting = { executeScript: async () => assert.fail('Started page fetch after stopping') };
    w.context.pdfArgs = ['https://journal.example.org/paper.pdf', pageUrl, 'old'];
    await assert.rejects(vm.runInContext('downloadPdfWithPageFallback(...pdfArgs)', w.context));
  }
});

test('page text is saved for the URL fallback only when the setting is on and it is a single webpage', async () => {
  for (const pageTextFallback of [true, false]) {
    const w = await worker();
    w.data.jobQueue = { version: 1, paused: true, jobs: [] };
    const job = await w.startPipelineRequest({ pdfUrl: fallbackUrl, pageUrl: fallbackUrl, sourceType: 'webpage', sourceTitle: 'Article',
      pageText: 'Article body', settings: { ...settings.DEFAULT_SETTINGS, pageTextFallback } });
    assert.equal(w.data.jobQueue.jobs[0].importMethod, 'url');
    assert.equal(w.data.jobQueue.jobs[0].pageTextFallback, pageTextFallback);
    assert.equal(w.files.get(job.runId)?.content, pageTextFallback ? 'Article body' : undefined);
  }
});

test('a rejected or failed URL import adds the saved page text once and releases it', async () => {
  for (const [step, sourceId] of [['add_source', null], ['wait_source', 'url-source']]) {
    const w = await pageFallbackWorker(step, { sourceId });
    await w.failPipeline('fallback', Object.assign(new Error('Source import failed.'), { code: 'SOURCE_IMPORT_REJECTED' }), 'notebook');
    const job = w.data.jobQueue.jobs[0];
    assert.equal(w.uploads.length, 1);
    assert.equal(w.uploads[0][2], fallbackText.content);
    assert.deepEqual([job.status, job.step, job.sourceId, job.importMethod, job.pageTextFallback], ['running', 'wait_source', 'text-source', 'text', false]);
    assert.equal(job.failedUrlSourceId, sourceId);
    assert.equal(w.files.size, 0);
  }
});

test('an uncertain URL import adopts a usable URL source after one read instead of adding text', async () => {
  const w = await pageFallbackWorker('add_source');
  w.context.listSources = async () => [{ id: 'late-url-source', url: fallbackUrl, status: api.SourceStatus.PROCESSING }];
  await w.failPipeline('fallback', 'Response unavailable.', 'notebook');
  const job = w.data.jobQueue.jobs[0];
  assert.deepEqual([job.step, job.sourceId, job.pageTextFallback, w.uploads.length], ['wait_source', 'late-url-source', true, 0]);
  assert.equal(w.files.size, 1);
  w.context.listSources = async () => [{ id: 'late-url-source', status: api.SourceStatus.READY }];
  w.context.getNotebookTitle = async () => 'Article';
  w.context.generateAudio = async () => ({ taskId: 'audio', status: 'in_progress' });
  await w.listener({ name: runtime.PIPELINE_ALARM_NAME });
  assert.equal(w.files.size, 0);
});

test('an uncertain page text add fails without replay and an unreadable notebook keeps the URL failure', async () => {
  const w = await pageFallbackWorker('add_source');
  w.context.addTextSource = async (...args) => { w.uploads.push(args); throw Object.assign(new Error('Uncertain'), { code: 'TRANSIENT_MUTATION_UNCERTAIN' }); };
  await w.failPipeline('fallback', Object.assign(new Error('Source import failed.'), { code: 'SOURCE_IMPORT_REJECTED' }), 'notebook');
  assert.deepEqual([w.data.jobQueue.jobs[0].status, w.uploads.length, w.files.size], ['error', 1, 0]);
  const restored = await worker({ initialQueue: w.data.jobQueue });
  restored.context.addTextSource = async () => assert.fail('Text add replayed');
  await restored.reconcilePipelineRuntime();
  const unreadable = await pageFallbackWorker('add_source');
  unreadable.context.listSources = async () => { throw new Error('Read failed'); };
  await unreadable.failPipeline('fallback', 'Source import failed.', 'notebook');
  assert.deepEqual([unreadable.data.jobQueue.jobs[0].status, unreadable.uploads.length, unreadable.files.size], ['error', 0, 0]);
});

test('saved page text survives a deferred source read but not unrelated waits', async () => {
  const w = await worker();
  for (const [step, retained] of [['wait_read', true], ['wait_source', true], ['wait_artifacts', false]]) {
    assert.equal(w.shouldRetainJobPdf({ step, pageTextFallback: true }), retained);
  }
  assert.equal(w.shouldRetainJobPdf({ step: 'wait_read' }), false);
});

test('stopping during the page text add keeps the accepted text source identity', async () => {
  const w = await pageFallbackWorker('wait_source', { sourceId: 'url-source' });
  let finish;
  w.context.addTextSource = () => new Promise(resolve => { finish = resolve; });
  w.context.listSources = async () => [{ id: 'url-source', url: fallbackUrl, status: api.SourceStatus.ERROR }];
  const pending = w.tickSourcePoll(structuredClone(w.data.jobQueue.jobs[0]));
  await settleUntil(() => !!finish);
  await w.stopPipelineRequest('fallback', 'keep');
  finish({ id: 'late-text-source' });
  await pending;
  const job = w.data.jobQueue.jobs[0];
  assert.deepEqual([job.status, job.sourceId, job.replacementSourceId, job.failedUrlSourceId], ['stopped', 'late-text-source', 'late-text-source', 'url-source']);
  assert.equal(w.files.size, 0);
});

test('registered PDFs reconcile by ID across restarts without repeating local or fallback uploads', async () => {
  for (const local of [true, false]) {
    const w = await worker();
    installQueueService(w);
    w.context.chrome.permissions = { contains: async () => true };
    w.context.fetch = async () => new Response('%PDF-1.7\n copy', { headers: { 'content-type': 'application/pdf' } });
    let uploads = 0, interrupted;
    w.context.addFileSource = async (id, name, data, mime, onStage) => {
      uploads++;
      await onStage('pdf-id', 'start');
      await onStage('pdf-id', 'finalize');
      interrupted = structuredClone(w.data.jobQueue);
      throw Object.assign(new Error('No acknowledgement'), {
        code: 'TRANSIENT_MUTATION_UNCERTAIN', sourceId: 'pdf-id', uploadStage: 'finalize',
      });
    };
    const message = { pdfUrl: 'https://journal.example.org/articles/a.pdf', pdfEvidence: 'citation_pdf_url', paywalled: true,
      settings: { ...settings.DEFAULT_SETTINGS, generateInfographic: false, notificationEnabled: false } };
    await w.startPipelineRequest(message, local ? { filename: 'paper.pdf', fileData: btoa('%PDF-1.7\n content') } : null);
    await settleUntil(() => w.data.pipelineState.step === 'wait_source');
    assert.equal(w.data.pipelineState.sourceId, 'pdf-id');
    assert.equal(w.data.pipelineState.uploadUnconfirmed, true);
    assert.equal(w.data.pipelineState.uploadStage, 'finalize');
    const restarted = await worker({ initialQueue: interrupted });
    const job = () => structuredClone(restarted.data.pipelineState);
    assert.equal(job().step, 'wait_source');
    assert.equal(job().sourceId, 'pdf-id');
    assert.equal(job().uploadUnconfirmed, true);
    assert.equal(job().importMethod, 'file');
    restarted.context.listSources = async () => [{ id: 'other', status: api.SourceStatus.READY }];
    await restarted.tickSourcePoll(job());
    assert.equal(job().step, 'wait_source');
    restarted.context.listSources = async () => [{ id: 'pdf-id', status: api.SourceStatus.READY }];
    restarted.context.getNotebookTitle = async () => 'Ready';
    restarted.context.generateAudio = async () => ({ taskId: 'audio', status: 'in_progress' });
    await restarted.tickSourcePoll(job());
    assert.equal(job().step, 'wait_artifacts');
    assert.equal(job().uploadUnconfirmed, false);
    assert.equal(uploads, 1);
  }
});

test('a rejected PDF finalization keeps the registered source and notebook for inspection', async () => {
  const w = await worker();
  installQueueService(w);
  w.context.addFileSource = async (id, name, data, mime, onStage) => {
    await onStage('rejected-id', 'finalize');
    throw Object.assign(new Error('PDF_UPLOAD_REJECTED: Gemini Notebook rejected the PDF upload.'), { code: 'PDF_UPLOAD_REJECTED' });
  };
  await w.startPipelineRequest({}, { filename: 'paper.pdf', fileData: btoa('%PDF-1.7\n retained bytes') });
  await settleUntil(() => w.data.pipelineState.status === 'error');
  assert.equal(w.data.pipelineState.failure.code, 'PDF_UPLOAD_REJECTED');
  assert.equal(w.data.pipelineState.sourceId, 'rejected-id');
  assert.ok(w.data.pipelineState.notebookUrl);
});

test('quiz and flashcards use the requested language from the saved job', async () => {
  for (const name of ['Quiz', 'Flashcards']) {
    const w = await worker();
    const job = { ...running(), step: 'wait_source', sourceId: 'source',
      settings: { ...settings.DEFAULT_SETTINGS, generateAudio: false, generateInfographic: false,
        ['generate' + name]: true, language: 'ko' } };
    w.data.pipelineState = job;
    w.context.listSources = async () => [{ id: 'source', status: api.SourceStatus.READY }];
    w.context.getNotebookTitle = async () => 'Paper';
    let submitted;
    w.context['generate' + name] = async (...args) => { submitted = args; return { taskId: 'quiz-id', status: 'pending' }; };
    await w.tickSourcePoll(job);
    assert.equal(submitted[5], 'ko');
  }
});

test('deferred generation belongs to one queued notebook and survives a worker restart', async () => {
  const w = await worker();
  w.data.jobQueue.paused = true;
  const opts = { ...settings.DEFAULT_SETTINGS, generateAudio: false, generateInfographic: false, generateQuiz: true,
    quizQuestionTypes: [2, 4], language: 'ko' };
  const first = await w.startPipelineRequest({ pdfUrl: 'https://example.org/a.pdf', settings: opts, generateLater: true });
  const second = await w.startPipelineRequest({ pdfUrl: 'https://example.org/b.pdf', settings: { ...opts, generateLater: true } });
  assert.ok(first.ok && second.ok);
  const [a, b] = w.data.jobQueue.jobs;
  assert.equal(a.generateLater, true);
  assert.equal(b.generateLater, false);
  assert.equal(w.data.userSettings.generateLater, undefined);
  Object.assign(a, { status: 'running', step: 'wait_source', notebookId: 'first', sourceId: 'source', stepStartedAt: new Date().toISOString() });
  const restart = await worker({ initialQueue: w.data.jobQueue });
  restart.data.userSettings.quizQuestionTypes = [1];
  restart.context.listSources = async () => [{ id: 'source', status: api.SourceStatus.READY }];
  restart.context.getNotebookTitle = async () => 'Paper';
  const calls = [];
  restart.context.generateQuiz = async (...args) => { calls.push(args); return { taskId: 'scheduled-quiz', status: 'scheduled' }; };
  await restart.tickSourcePoll(structuredClone(restart.data.jobQueue.jobs[0]));
  assert.equal(calls.length, 1);
  assert.deepEqual(structuredClone(calls[0].at(-1)), { later: true, questionTypes: [2, 4] });
  assert.equal(restart.data.jobQueue.jobs[0].tasks[0].status, 'scheduled');
  assert.equal(restart.data.jobQueue.jobs[0].scheduledObserved, true);
  assert.equal(restart.data.jobQueue.jobs[1].status, 'queued');
});

test('invalid timing or question types cannot enqueue, including incompatible mixed requests', async () => {
  const w = await worker();
  for (const key of ['generateDataTable', 'generateMindMap']) {
    await assert.rejects(w.startPipelineRequest({ pdfUrl: 'https://example.org/a', generateLater: true,
      settings: { generateAudio: true, [key]: true } }), { code: 'UNSUPPORTED_DEFERRED_REQUEST' });
  }
  await assert.rejects(w.startPipelineRequest({ pdfUrl: 'https://example.org/a', generateLater: 1 }), { code: 'UNSUPPORTED_DEFERRED_REQUEST' });
  await assert.rejects(w.startPipelineRequest({ pdfUrl: 'https://example.org/a', settings: { generateQuiz: true, quizQuestionTypes: [] } }),
    { code: 'INVALID_QUIZ_TYPES' });
  assert.equal(w.data.jobQueue.jobs.length, 0);
});

test('an explicit data table refusal preserves the completed audio and never repeats the request', async () => {
  const w = await worker();
  w.data.pipelineState = { ...running(), step: 'wait_source', sourceId: 'source', settings: { ...settings.DEFAULT_SETTINGS,
    generateInfographic: false, generateDataTable: true, chimeEnabled: false, autoOpenNotebook: false, notificationEnabled: false } };
  w.context.listSources = async () => [{ id: 'source', status: api.SourceStatus.READY }];
  w.context.getNotebookTitle = async () => 'Paper';
  w.context.generateAudio = async () => ({ taskId: 'done-audio', status: 'completed' });
  let attempts = 0;
  w.context.generateDataTable = async () => {
    attempts++;
    throw Object.assign(new Error('Refused'), { code: 'RPC_REJECTED', rpcCode: 3 });
  };
  await w.tickSourcePoll(structuredClone(w.data.pipelineState));
  await w.tickArtifactPoll(structuredClone(w.data.pipelineState));
  assert.equal(attempts, 1);
  assert.equal(w.data.pipelineState.status, 'completed');
  assert.equal(w.data.pipelineState.tasks[0].taskId, 'done-audio');
  assert.equal(w.data.pipelineState.tasks[0].status, 'completed');
  assert.equal(i18n.taskStatusLabel(w.data.pipelineState.tasks[1]), 'Request rejected');
  assert.equal(i18n.taskStatusLabel({ status: 'uncertain' }), 'Needs checking');
});
