import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  PIPELINE_ALARM_NAME,
  PIPELINE_POLL_PERIOD_MINUTES,
  createExclusiveRunner,
  canStopPipeline,
  interruptedPipelineUpdate,
  pollingElapsedMs,
  runtimeRecoveryAction,
} from '../runtime-policy.js';
import {
  httpOriginPattern,
  needsOptionalPdfAccess,
  sameHttpOrigin,
} from '../site-permissions.js';

test('store manifest uses minimum permissions and a production-safe alarm baseline', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));

  assert.equal(manifest.name, '__MSG_extensionName__');
  assert.equal(manifest.description, '__MSG_extensionDescription__');
  assert.equal(manifest.default_locale, 'en');
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.minimum_chrome_version, '120');
  assert.equal(manifest.permissions.includes('cookies'), false);
  assert.equal(manifest.host_permissions.includes('*://*/*'), false);
  assert.deepEqual(manifest.optional_host_permissions, ['http://*/*', 'https://*/*']);
  assert.equal(PIPELINE_ALARM_NAME, 'pipeline-poll');
  assert.equal(PIPELINE_POLL_PERIOD_MINUTES, 0.5);
});

test('ScholarRelay branding and package identity stay aligned', async () => {
  const [manifestText, packageText, englishLocaleText, koreanLocaleText, chineseLocaleText, popupText, popupScriptText, backgroundText, readmeText, privacyText, packageScript] =
    await Promise.all([
      readFile(new URL('../manifest.json', import.meta.url), 'utf8'),
      readFile(new URL('../package.json', import.meta.url), 'utf8'),
      readFile(new URL('../_locales/en/messages.json', import.meta.url), 'utf8'),
      readFile(new URL('../_locales/ko/messages.json', import.meta.url), 'utf8'),
      readFile(new URL('../_locales/zh_CN/messages.json', import.meta.url), 'utf8'),
      readFile(new URL('../popup.html', import.meta.url), 'utf8'),
      readFile(new URL('../popup.js', import.meta.url), 'utf8'),
      readFile(new URL('../background.js', import.meta.url), 'utf8'),
      readFile(new URL('../README.md', import.meta.url), 'utf8'),
      readFile(new URL('../PRIVACY.md', import.meta.url), 'utf8'),
      readFile(new URL('../scripts/package-store.ps1', import.meta.url), 'utf8'),
    ]);

  const manifest = JSON.parse(manifestText);
  const packageJson = JSON.parse(packageText);
  const englishLocale = JSON.parse(englishLocaleText);
  const koreanLocale = JSON.parse(koreanLocaleText);
  const chineseLocale = JSON.parse(chineseLocaleText);
  assert.equal(packageJson.name, 'scholar-relay');
  assert.equal(packageJson.version, manifest.version);
  assert.equal(manifest.short_name, 'ScholarRelay');
  for (const locale of [englishLocale, koreanLocale, chineseLocale]) {
    assert.ok(locale.extensionName.message.startsWith('Scholar Relay'));
    assert.ok(locale.extensionName.message.length <= 75);
    assert.ok(locale.extensionDescription.message.length <= 132);
  }
  assert.match(englishLocale.extensionDescription.message, /Gemini Notebook/);
  assert.match(koreanLocale.extensionDescription.message, /Gemini Notebook/);
  assert.match(chineseLocale.extensionDescription.message, /Gemini Notebook/);
  assert.doesNotMatch(`${popupText}\n${backgroundText}`, /Chrome PDF to NotebookLM/);
  assert.match(popupText, /Open in Gemini Notebook|Gemini Notebook names/);
  assert.match(popupScriptText, /lastProgressSignature/);
  assert.match(popupScriptText, /addEventListener\('keydown'/);
  assert.match(popupScriptText, /aria-expanded/);
  assert.match(popupScriptText, /state\.status === 'stopped'.*cls = 'stopped'/);
  // Artifact-detail visibility and nonterminal presentation are exercised in
  // queue-status-smoke with real completed, scheduled and handed-off DOM states.
  assert.match(readmeText, /formerly NotebookLM/);
  assert.match(privacyText, /^# Privacy Policy for ScholarRelay/m);
  assert.match(packageScript, /scholar-relay-v\$\(\$manifest\.version\)\.zip/);
  assert.doesNotMatch(packageScript, /\$outputPath\s*=.*-store\.zip/);
  assert.match(packageScript, /\$checksumPath = "\$outputPath\.sha256"/);
  assert.match(packageScript, /detection-policy\.js/);
  assert.match(packageScript, /pdf-file-policy\.js/);
  assert.match(packageScript, /_locales\/en\/messages\.json/);
  assert.match(packageScript, /_locales\/ko\/messages\.json/);
  assert.match(packageScript, /_locales\/zh_CN\/messages\.json/);
});

test('runtime recovery recreates only missing polling alarms', () => {
  assert.equal(runtimeRecoveryAction({ status: 'running', step: 'wait_source' }, false), 'create_alarm');
  assert.equal(runtimeRecoveryAction({ status: 'running', step: 'wait_artifacts' }, false), 'create_alarm');
  assert.equal(runtimeRecoveryAction({ status: 'running', step: 'wait_artifacts' }, true), 'none');
  assert.equal(runtimeRecoveryAction({ status: 'completed', step: 'done' }, true), 'clear_alarm');
  assert.equal(runtimeRecoveryAction({ status: 'handed_off', step: 'wait_artifacts' }, true), 'clear_alarm');
  assert.equal(runtimeRecoveryAction({ status: 'handed_off', step: 'wait_artifacts' }, false), 'none');
});

test('runtime recovery stops interrupted non-idempotent phases', () => {
  for (const step of ['auth', 'create_notebook', 'add_source', 'generate_artifacts']) {
    assert.equal(runtimeRecoveryAction({ status: 'running', step }, false), 'interrupt');
  }

  const update = interruptedPipelineUpdate({
    step: 'generate_artifacts',
    notebookUrl: 'https://notebook.google.com/notebook/example',
  });
  assert.equal(update.status, 'error');
  assert.match(update.error, /avoid duplicate notebooks or artifacts/i);
  assert.match(update.error, /Open the existing notebook/i);
});

test('pipeline stop is limited to the matching run in polling phases', () => {
  assert.equal(canStopPipeline({ status: 'running', runId: 'a', step: 'wait_source' }, 'a'), true);
  assert.equal(canStopPipeline({ status: 'running', runId: 'a', step: 'wait_artifacts' }, 'a'), true);
  assert.equal(canStopPipeline({ status: 'running', runId: 'a', step: 'generate_artifacts' }, 'a'), false);
  assert.equal(canStopPipeline({ status: 'running', runId: 'b', step: 'wait_source' }, 'a'), false);
});

test('delayed alarm timing preserves the original wall-clock timeout', () => {
  const startedAt = '2026-08-30T00:00:00.000Z';
  const delayedWake = Date.parse('2026-08-30T00:21:00.000Z');
  assert.equal(pollingElapsedMs(startedAt, delayedWake), 21 * 60 * 1000);
  assert.equal(pollingElapsedMs('invalid', delayedWake), Number.POSITIVE_INFINITY);
});

test('exclusive poll runner skips overlap and unlocks after completion', async () => {
  const runExclusive = createExclusiveRunner();
  let releaseFirst;
  const first = runExclusive(() => new Promise(resolve => { releaseFirst = resolve; }));
  assert.equal(await runExclusive(async () => {}), false);
  releaseFirst();
  assert.equal(await first, true);
  assert.equal(await runExclusive(async () => {}), true);
});

test('PDF permission helpers request only a different HTTP origin', () => {
  assert.equal(httpOriginPattern('https://cdn.example.org/paper.pdf'), 'https://cdn.example.org/*');
  assert.equal(httpOriginPattern('file:///C:/paper.pdf'), null);
  assert.equal(sameHttpOrigin('https://example.org/page', 'https://example.org/paper.pdf'), true);
  assert.equal(sameHttpOrigin('https://example.org/page', 'https://cdn.example.org/paper.pdf'), false);
  assert.equal(needsOptionalPdfAccess('https://example.org/page', 'https://example.org/paper.pdf'), false);
  assert.equal(needsOptionalPdfAccess('https://example.org/page', 'https://cdn.example.org/paper.pdf'), true);
});

test('1.6.0 release materials retain all localized disclosures and both notes', async () => {
  const read = file => readFile(new URL('../docs/releases/' + file, import.meta.url), 'utf8');
  const [notes, previous, current] = await Promise.all([
    read('v1.6.0.md'), read('v1.5.6-store-listing.md'), read('v1.6.0-store-listing.md'),
  ]);
  const sections = contents => contents.trim().split(/^## /m).slice(1).map(section => section.trim().split(/\r?\n\r?\n/));
  assert.deepEqual(sections(notes).map(([name]) => name), ['English', '한국어']);
  const oldListings = sections(previous);
  const listings = sections(current);
  assert.equal(listings.length, 14);
  for (const [index, [name, ...body]] of listings.entries()) {
    assert.equal(name, oldListings[index][0]);
    assert.ok(body.join('\n\n').length <= 16000, name);
    assert.match(body[3], /CSV/, name);
    assert.deepEqual(body.slice(4), oldListings[index].slice(4), name);
  }
});
