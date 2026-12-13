import { pdfWaitReason } from './source-import.js';
import { canRecoverPageText, extractPageText } from './page-text.js';
import { activeUsage, actionLimited, formatReset } from './usage.js';
import { queueHandoff, jobHandoff, jobPhase, isUnfinishedJob, jobElapsedText, jobReadyCount, hasJobActivity } from './job-queue.js';
import { DEFAULT_SETTINGS as DEFAULTS, selectedArtifacts, supportsLater } from './settings.js';
import { t, localizeStaticDocument, progressDetail, errorSummary, generationLimitSummary, pdfWaitSummary, artifactLabel, taskStatusLabel, artifactMetadataText } from './i18n.js';
import { inspectPaperPage } from './content.js';
import { choosePdfTitle, choosePdfFileTitle } from './pdf-metadata.js';
import { directDetectionMatchesTab } from './detection-policy.js';
import {
    MAX_PDF_UPLOAD_BYTES,
    assertPdfUploadSize,
    hasPdfSignature,
    readResponseWithinLimit,
} from './pdf-file-policy.js';
import { httpOriginPattern, needsOptionalPdfAccess } from './site-permissions.js';

/**
 * Popup script: reads pipeline state from background service worker
 * and renders the UI. Triggers pipeline start on button click.
 * All persistent state lives in chrome.storage.local.
 */

localizeStaticDocument();
const contentEl = document.getElementById('content');
const queueEl = document.getElementById('job-queue');
contentEl.addEventListener('click', event => {
    const summary = event.target.closest('#artifact-summary');
    if (summary) void openSettings(summary);
});
let selectedRunId = new URLSearchParams(location.search).get('runId') || null;
let lastQueueHtml = '';
let lastProgressSignature = null;
let queueSnapshot = { jobs: [], paused: false };
let usageSnapshot = null;
const pageTextChoices = new Set();
function renderUsage() {
    renderTiming();
    const window = activeUsage(usageSnapshot);
    const locale = chrome.i18n?.getUILanguage?.();
    const subtitle = document.querySelector('.header .subtitle');
    if (subtitle) {
        subtitle.textContent = window ? t('Usage $1% · $2', [new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(window.code === 2 && window.used >= 100 ? 100 : 100 - window.remaining), formatReset(window.resetsAt, locale)]) : t('Send papers to Gemini Notebook');
        subtitle.title = window ? formatReset(window.resetsAt, locale, Date.now(), true) : '';
    }
    const types = { Audio: 'audio', Video: 'video', Report: 'report', Quiz: 'quiz', Flashcards: 'flashcards', Infographic: 'infographic', SlideDeck: 'slide_deck', MindMap: 'mind_map', DataTable: 'data_table' };
    for (const [suffix, type] of Object.entries(types)) {
        const label = document.getElementById('s-generate' + suffix)?.closest('.s-section-header')?.querySelector('.s-section-title');
        if (!label) continue;
        label.dataset.baseLabel ||= label.textContent;
        label.textContent = label.dataset.baseLabel + (actionLimited(usageSnapshot, type) ? ' · ' + t('Limit') : '');
    }
}
function retryHint(job) {
    const at = job.retryAt || job.nextEligibleAt || job.failure?.nextEligibleAt || job.tasks?.find(task => task.nextEligibleAt > Date.now())?.nextEligibleAt;
    return Number.isFinite(at) && at > Date.now() ? t('Server wait until $1.', [formatReset(at, chrome.i18n?.getUILanguage?.())]) : '';
}
function pageTextActions(job) {
    if (!canRecoverPageText(job)) return '';
    const id = escapeHtml(job.runId);
    if (!pageTextChoices.has(job.runId)) return '<button data-page-text="' + id + '">' + escapeHtml(t('Import page text')) + '</button>';
    return '<span role="status">' + escapeHtml(t('Sends tab text to Google as a text source. May include sign-in-only content.')) + '</span>' +
        '<button data-page-text-confirm="' + id + '">' + escapeHtml(t('Import page text')) + '</button><button data-page-text-back="' + id + '">' + escapeHtml(t('Back')) + '</button>';
}
function wirePageText(root) {
    root.querySelectorAll('[data-page-text]').forEach(button => button.onclick = async () => { pageTextChoices.add(button.dataset.pageText); await refreshQueue(); });
    root.querySelectorAll('[data-page-text-back]').forEach(button => button.onclick = async () => { pageTextChoices.delete(button.dataset.pageTextBack); await refreshQueue(); });
    root.querySelectorAll('[data-page-text-confirm]').forEach(button => button.onclick = async () => {
        const job = queueSnapshot.jobs.find(item => item.runId === button.dataset.pageTextConfirm);
        if (!canRecoverPageText(job)) return;
        button.disabled = true;
        try {
            // Keep the permission request directly in the consent gesture.
            const origin = httpOriginPattern(job.pageTextFailure.url);
            if (!origin || !await chrome.permissions.request({ origins: [origin] })) return;
            const tab = await chrome.tabs.get(job.pageTabId).catch(() => null);
            if (!tab || tab.url !== job.pageTextFailure.url) throw new Error(t('Open the original page to import its text.'));
            const result = await chrome.runtime.sendMessage({ type: 'RECOVER_PAGE_TEXT', runId: job.runId, tabId: tab.id, confirmed: true });
            if (!result?.ok) throw new Error(result?.message || t('Page text could not be imported. Check the existing notebook.'));
            pageTextChoices.delete(job.runId);
            await refreshQueue();
        } catch (error) { showError(error.message); }
        finally { button.disabled = false; }
    });
}

function updateQueueGuidance() {
    const guidance = document.getElementById('queue-guidance');
    const phase = queueHandoff(queueSnapshot.jobs);
    const text = phase === 'local' ? t('You can close this popup, but keep Chrome open for the remaining work.')
        : phase === 'scheduled' ? t('Gemini Notebook will generate scheduled artifacts later. You can close Chrome.')
        : phase === 'accepted' ? t('You can close Chrome. Gemini Notebook keeps generating.') : '';
    if (contentEl.dataset.renderMode === 'progress') {
        if (guidance.nextElementSibling !== contentEl) contentEl.before(guidance);
    } else if (guidance.previousElementSibling !== contentEl) contentEl.after(guidance);
    guidance.classList.toggle('local', phase === 'local');
    guidance.hidden = !text;
    if (guidance.textContent !== text) guidance.textContent = text;
}

function handoffMessage(job) {
    if (job.step === 'wait_source' && job.uploadUnconfirmed) return progressDetail(job);
    if (job.failure?.code === 'PDF_UPLOAD_REJECTED') return errorSummary(job.failure);
    if (job.status === 'running' && job.step === 'wait_pdf_access') return pdfWaitSummary(job);
    if (job.status === 'handed_off') return t('Local monitoring ended. Check this notebook for scheduled or running results.');
    const limit = generationLimitSummary(job.tasks, job.usageResetAt);
    if (limit) return limit;
    const wait = retryHint(job);
    if (wait) return wait;
    if (job.status === 'queued' && queueSnapshot.serviceBlock) return t('Waiting for connection. Your paper is saved.');
    if (job.status === 'completed' && !job.tasks?.length) return t('Source imported. No artifacts requested.');
    return {
        saved: '',
        accepted: '',
        scheduled: '',
        preparing: '',
        attention: t('This paper needs attention. Other queued papers can continue.'),
        check: t('Some requests may still be running in Gemini Notebook. Check this notebook for the result.'),
        failed: t('Some requests failed. Check this notebook for details.'),
        ready: t('Artifacts are ready. You can move on to another paper.'),
    }[jobHandoff(job)];
}

function taskSummary(job) {
    if (!['wait_artifacts', 'done'].includes(job.failedStep || job.step)) return '';
    const tasks = job.tasks || [];
    const names = tasks.map(task => artifactLabel(task.type).replace(/^[^\p{L}\p{N}]+/u, '') + ' ' + taskStatusLabel(task));
    return names.length > 2 ? names.slice(0, 2).join(' · ') + ' +' + (names.length - 2) : names.join(' · ');
}

function queuePhase(job) {
    if (job.status === 'queued' && queueSnapshot.serviceBlock) return t('Connection needed');
    return {
        queued: t('Queued'), ready: t('Ready'), stopped: t('Stopped'),
        attention: t('Action needed'), check: t('Needs checking'),
        generating: t('Generating'), scheduled: t('Scheduled'), preparing: t('Preparing'),
    }[jobPhase(job)];
}

// Match stable row identity and action, never an index that may now delete a different job.
function rememberFocus(root) {
    const el = document.activeElement;
    if (!root.contains(el)) return () => {};
    const card = el.closest('[data-job]');
    const key = card?.dataset.job;
    const index = [...root.querySelectorAll('[data-job]')].indexOf(card);
    const sameAction = candidate => candidate.tagName === el.tagName && candidate.id === el.id &&
        candidate.className === el.className && JSON.stringify(candidate.dataset) === JSON.stringify(el.dataset) &&
        (el.tagName !== 'SUMMARY' || el.textContent === candidate.textContent || el.parentElement?.id === 'finished-jobs');
    return () => {
        const cards = [...root.querySelectorAll('[data-job]')];
        const scope = key ? cards.find(item => item.dataset.job === key) : root;
        let target = [...(scope?.querySelectorAll('button, a, summary') || [])].find(sameAction);
        if (!target && key) target = (scope || cards[index])?.querySelector('.job-title');
        if (target?.closest('details:not([open])')) target = target.closest('details').querySelector('summary');
        const fallback = root === queueEl ? root.querySelector('#btn-pause-queue') : root.querySelector('#btn-reset');
        (target || fallback)?.focus({ preventScroll: true });
    };
}

function queueStatusHtml(job) {
    const count = jobReadyCount(job);
    const activity = hasJobActivity(job) ? ' is-active' : '';
    const phase = queuePhase(job);
    const countText = count ? t('$1/$2 ready', [count.ready, count.total]) : '';
    const clockLabel = job.step === 'wait_pdf_access' && job.status === 'running' ? t('Waiting for you') : job.status === 'queued' ? t('Time queued') : t('Elapsed time');
    // Clock content is deliberately excluded from the HTML comparison below.
    return '<div class="job-phase"><span class="job-activity' + activity + '" aria-hidden="true"></span>' +
        '<span class="job-phase-label" title="' + escapeHtml(phase) + '">' + escapeHtml(phase) + '</span>' +
        (count ? '<span class="job-ready-count">' + escapeHtml(countText) + '</span>' : '') +
        '<span class="job-elapsed" data-elapsed="' + escapeHtml(job.runId) + '" title="' + escapeHtml(clockLabel) + '" role="timer" aria-live="off"></span></div>';
}

function updateElapsedTimes() {
    renderUsage();
    const jobs = new Map(queueSnapshot.jobs.map(job => [job.runId, job]));
    const now = Date.now();
    for (const element of queueEl.querySelectorAll('[data-elapsed]')) {
        const job = jobs.get(element.dataset.elapsed);
        const elapsed = job ? jobElapsedText(job, now) : '';
        const text = job?.status === 'running' && job.step === 'wait_pdf_access'
            ? (elapsed ? t('Waiting $1', [elapsed]) : t('Waiting for you')) : elapsed;
        if (element.textContent !== text) element.textContent = text;
    }
}

const cancellationChoices = new Map();
function cancellationActions(job) {
    const id = escapeHtml(job.runId);
    const button = (key, label) => '<button data-' + key + '="' + id + '">' + escapeHtml(t(label)) + '</button>';
    if (job.cleanupStatus === 'unknown') return '<span role="status">' + escapeHtml(t('Deletion needs checking')) + '</span>';
    if (job.status === 'stopping' || job.cleanupStatus === 'deleting') return '<span role="status">' + escapeHtml(t(job.cleanupStatus === 'deleting' ? 'Deleting...' : 'Stopping...')) + '</span>';
    const choice = cancellationChoices.get(job.runId);
    if (choice) return (choice === 'delete' ? '<span>' + escapeHtml(t('Deletes this notebook and all its sources and results.')) + '</span>' : '') +
        (choice === 'stop' ? button('cancel-keep', 'Stop and keep notebook') : '') +
        button('cancel-delete', choice === 'stop' ? 'Stop and delete notebook' : 'Delete notebook') + button('cancel-back', 'Back');
    if (['queued', 'running'].includes(job.status)) return button('cancel', 'Cancel');
    if (['error', 'stopped'].includes(job.status) && job.notebookId && !job.notebookDeletedAt) return button('cleanup', 'Delete notebook');
    return '';
}
function wireCancellation(root) {
    const bind = (key, fn) => root.querySelectorAll('[data-' + key + ']').forEach(button => button.addEventListener('click', () => fn(button.getAttribute('data-' + key), button)));
    const refresh = async () => { lastProgressSignature = null; await refreshQueue(); if (selectedRunId) renderProgress(queueSnapshot.jobs.find(j => j.runId === selectedRunId)); };
    bind('cancel', async id => {
        try {
            const job = queueSnapshot.jobs.find(j => j.runId === id);
            if (job?.status === 'queued') {
                const result = await chrome.runtime.sendMessage({ type: 'ABORT_PIPELINE', runId: id });
                if (result?.code === 'CANCEL_CHOICE_REQUIRED') cancellationChoices.set(id, 'stop');
                else if (!result?.ok) throw new Error(result?.message);
            } else cancellationChoices.set(id, 'stop');
            await refresh();
        } catch (error) { showError(error.message); }
    });
    bind('cleanup', async id => { cancellationChoices.set(id, 'delete'); await refresh(); });
    bind('cancel-back', async id => { cancellationChoices.delete(id); await refresh(); });
    const apply = async (id, button, intent) => {
        button.disabled = true;
        try {
            const result = await chrome.runtime.sendMessage({ type: cancellationChoices.get(id) === 'delete' ? 'DELETE_JOB_NOTEBOOK_EXPLICIT' : 'ABORT_PIPELINE', runId: id, intent });
            if (!result?.ok) throw new Error(result?.message || 'Could not stop this job.');
            cancellationChoices.delete(id);
            await refresh();
            if (selectedRunId === id && queueSnapshot.jobs.find(j => j.runId === id)?.status === 'stopped') { selectedRunId = null; await detectAndRender(); }
        } catch (error) { showError(error.message); } finally { button.disabled = false; }
    };
    bind('cancel-keep', (id, button) => apply(id, button, 'keep'));
    bind('cancel-delete', (id, button) => apply(id, button, 'delete'));
}

function connectionHoldHtml(block) {
    if (!block) return '';
    const canOpen = ['SESSION_ACCESS_REQUIRED', 'AUTH_REQUIRED'].includes(block.code);
    const appUrl = ['https://notebook.google.com/', 'https://notebooklm.google.com/'].includes(block.sessionAppUrl)
        ? block.sessionAppUrl : 'https://notebook.google.com/';
    return '<div class="queue-connection" role="status"><p class="s-help">' +
        (block.code === 'SESSION_ACCESS_REQUIRED' ? '<strong>' + escapeHtml(t('Check access')) + '</strong> · ' : '') +
        escapeHtml(errorSummary(block)) + '</p><div class="job-actions">' +
        (canOpen ? '<a id="open-session-app" href="' + appUrl + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(t('Open notebook')) + '</a>' : '') +
        '<button class="btn-secondary" id="btn-retry-connection">' + escapeHtml(t('Try connection')) + '</button></div></div>';
}

async function refreshQueue() {
    const queue = await chrome.runtime.sendMessage({ type: 'GET_QUEUE' });
    if (!Array.isArray(queue?.jobs)) throw new Error(queue?.error || 'Could not read the saved queue.');
    queueSnapshot = queue;
    updateQueueGuidance();
    const active = queue.jobs.filter(isUnfinishedJob);
    const finished = queue.jobs.filter(job => !isUnfinishedJob(job)).reverse();
    const card = job => {
        const summary = taskSummary(job);
        return '<article class="job-card" data-job="' + escapeHtml(job.runId) + '">' +
            '<button class="job-title" dir="auto" data-show="' + escapeHtml(job.runId) + '">' + escapeHtml(job.sourceTitle || job.notebookTitle || job.pdfUrl || t('Source')) + '</button>' +
            queueStatusHtml(job) +
            (summary ? '<p class="task-summary">' + escapeHtml(summary) + '</p>' : '') +
            '<p class="job-hint">' + escapeHtml(handoffMessage(job)) + '</p>' +
            '<div class="job-actions">' + (job.notebookUrl ? '<a href="' + escapeHtml(job.notebookUrl) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(t('Open notebook')) + '</a>' : '') +
            (job.status === 'running' && job.step === 'wait_pdf_access' ?
                '<button data-show="' + escapeHtml(job.runId) + '">' + escapeHtml(t('Details')) + '</button>' +
                '<button data-pdf-file="' + escapeHtml(job.runId) + '">' + escapeHtml(t('Upload PDF and continue')) + '</button>' +
                (pdfWaitReason(job) === 'permission' ? '<button data-pdf-permission="' + escapeHtml(job.runId) + '">' + escapeHtml(t('Allow download and continue')) + '</button>' : '') : '') +
            pageTextActions(job) + cancellationActions(job) + '</div></article>';
    };
    const html = '<div class="queue-heading"><strong>' + escapeHtml(t('Paper queue')) + ' · ' + active.length + '</strong>' +
        '<button id="btn-pause-queue">' + escapeHtml(queue.paused ? t('Resume queue') : t('Pause queue')) + '</button></div>' +
        (queue.paused ? '<p class="s-help">' + escapeHtml(t('Queue paused. Jobs already started continue.')) + '</p>' : '') +
        connectionHoldHtml(queue.serviceBlock) +
        '<div class="job-list">' + active.map(card).join('') + '</div>' +
        (finished.length ? '<details id="finished-jobs"><summary>' + escapeHtml(t('Recent jobs')) + ' · ' + finished.length + '</summary><div class="job-list">' + finished.map(card).join('') + '</div><button class="btn-secondary" id="btn-clear-jobs">' + escapeHtml(t('Clear finished jobs')) + '</button></details>' : '');
    if (html !== lastQueueHtml) {
        const restore = rememberFocus(queueEl);
        const wasOpen = queueEl.querySelector('#finished-jobs')?.open;
        const scrollPositions = [...queueEl.querySelectorAll('.job-list')].map(el => el.scrollTop);
        queueEl.innerHTML = html;
        lastQueueHtml = html;
        if (wasOpen && queueEl.querySelector('#finished-jobs')) queueEl.querySelector('#finished-jobs').open = true;
        queueEl.querySelectorAll('.job-list').forEach((el,i) => { el.scrollTop = scrollPositions[i] || 0; });
        restore();
        queueEl.querySelector('#btn-retry-connection')?.addEventListener('click', async event => {
            event.currentTarget.disabled = true;
            try {
                const response = await chrome.runtime.sendMessage({ type: 'RESUME_SERVICE', blockId: queueSnapshot.serviceBlock?.id });
                if (!response?.ok) throw new Error(response?.message);
                await refreshQueue();
            } catch (error) { showError(error.message); }
            finally { queueEl.querySelector('#btn-retry-connection')?.removeAttribute('disabled'); }
        });
        queueEl.querySelectorAll('[data-pdf-file]').forEach(button => button.addEventListener('click', () => selectFallbackPdf(button.dataset.pdfFile)));
        queueEl.querySelectorAll('[data-pdf-permission]').forEach(button => button.addEventListener('click', () => allowFallbackDownload(queueSnapshot.jobs.find(job => job.runId === button.dataset.pdfPermission))));
        queueEl.querySelectorAll('[data-show]').forEach(button => button.addEventListener('click', async () => {
            selectedRunId = button.dataset.show;
            renderProgress(queueSnapshot.jobs.find(job => job.runId === selectedRunId));
            contentEl.scrollIntoView({ block: 'start' });
        }));
        wireCancellation(queueEl);
        wirePageText(queueEl);
        queueEl.querySelectorAll('[data-stop]').forEach(button => button.addEventListener('click', () => abortPipeline(button.dataset.stop)));
        queueEl.querySelector('#btn-pause-queue').addEventListener('click', async () => {
            try {
                const response = await chrome.runtime.sendMessage({ type: 'PAUSE_QUEUE', paused: !queueSnapshot.paused });
                if (!response?.ok) throw new Error(response?.message);
                await refreshQueue();
            } catch (error) { showError(error.message); }
        });
        queueEl.querySelector('#btn-clear-jobs')?.addEventListener('click', async () => {
            try {
                const response = await chrome.runtime.sendMessage({ type: 'RESET_STATE' });
                if (!response?.ok) throw new Error(response?.message);
                selectedRunId = null;
                await detectAndRender();
                await refreshQueue();
            } catch (error) { showError(error.message); }
        });
    }
    updateElapsedTimes();
    const selected = queue.jobs.find(job => job.runId === selectedRunId);
    if (selected) renderProgress(selected);
    return queue;
}

async function enqueueRequest(message) {
    const option = document.getElementById('generate-later');
    const generateLater = !!option?.checked;
    const settings = listenersWired ? await saveSettings() : ((await chrome.storage.local.get('userSettings')).userSettings || {});
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const pageTabId = tab && (tab.url === message.pageUrl || message.sources?.some(source => source.pageUrl === tab.url)) ? tab.id : null;
    const requestId = message.requestId || crypto.randomUUID();
    let response;
    try { response = await chrome.runtime.sendMessage({ ...message, pageTabId, requestId, settings, generateLater }); }
    catch (error) {
        const queue = await chrome.runtime.sendMessage({ type: 'GET_QUEUE' });
        const saved = queue?.jobs?.find(job => job.requestId === requestId);
        if (!saved) throw error;
        response = { ok: true, runId: saved.runId };
    }
    if (response?.ok && option) {
        option.checked = false;
        renderTiming();
    }
    return response;
}

async function showQueuedResponse(response) {
    selectedRunId = response.runId;
    await refreshQueue();
    startPolling();
}


// Pipeline steps -- 'keys' maps one or more background state step names to this display row
const STEPS = [
    { keys: ['auth', 'create_notebook'], label: t("Setup"), emoji: '🔑' },
    { keys: ['add_source', 'download_pdf', 'upload_pdf', 'wait_pdf_access'], label: t("Add Source"), emoji: '📄' },
    { keys: ['wait_source'], label: t("Processing Source"), emoji: '⏳' },
    {
        keys: ['generate_artifacts',
            'wait_artifacts'], label: t("Generate Artifacts"), emoji: '🎧'
    },
    { keys: ['done'], label: t("Complete"), emoji: '✅' },
];


// =========================================================================
// Settings schema
// =========================================================================



const SELECT_MAP = {
    's-audioFormat': 'audioFormat',
    's-language': 'language',
    's-videoStyle': 'videoStyle',
    's-infographicStylePreset': 'infographicStylePreset',
    's-infographicNativeStyle': 'infographicNativeStyle',
    's-collectionId': 'collectionId',
};
const RADIO_NAMES = [
    'audioLength', 'videoFormat', 'reportFormat',
    'quizQuantity', 'quizDifficulty',
    'flashcardsQuantity', 'flashcardsDifficulty',
    'infographicOrientation', 'infographicDetail',
    'slideDeckFormat', 'slideDeckLength',
];
// All artifact-type toggles (used for at-least-1 validation)
const ARTIFACT_TOGGLE_IDS = [
    's-generateAudio', 's-generateVideo', 's-generateReport',
    's-generateQuiz', 's-generateFlashcards', 's-generateInfographic',
    's-generateSlideDeck', 's-generateMindMap', 's-generateDataTable',
];
const TOGGLE_MAP = {
    's-generateAudio': 'generateAudio',
    's-generateVideo': 'generateVideo',
    's-generateReport': 'generateReport',
    's-generateQuiz': 'generateQuiz',
    's-generateFlashcards': 'generateFlashcards',
    's-generateInfographic': 'generateInfographic',
    's-generateSlideDeck': 'generateSlideDeck',
    's-generateMindMap': 'generateMindMap',
    's-generateDataTable': 'generateDataTable',
    's-notificationEnabled': 'notificationEnabled',
    's-chimeEnabled': 'chimeEnabled',
    's-autoOpenNotebook': 'autoOpenNotebook',
    's-useSourceTitleForNotebook': 'useSourceTitleForNotebook',
    's-pageTextFallback': 'pageTextFallback',
};
const TEXTAREA_MAP = {
    's-audioPrompt': 'audioPrompt',
    's-videoPrompt': 'videoPrompt',
    's-videoStylePrompt': 'videoStylePrompt',
    's-reportPrompt': 'reportPrompt',
    's-quizPrompt': 'quizPrompt',
    's-flashcardsPrompt': 'flashcardsPrompt',
    's-infographicPrompt': 'infographicPrompt',
    's-slideDeckPrompt': 'slideDeckPrompt',
    's-dataTablePrompt': 'dataTablePrompt',
};
// No ARTIFACT_SUB_OPTS needed: section collapse handles visibility.
// Toggles live in the header and are always visible.

// =========================================================================
// Settings load / save
// =========================================================================

async function loadSettings() {
    const result = await chrome.storage.local.get('userSettings');
    const s = { ...DEFAULTS, ...(result.userSettings || {}) };

    for (const [id, key] of Object.entries(SELECT_MAP)) {
        const el = document.getElementById(id);
        if (!el) continue;
        const value = s[key] ?? DEFAULTS[key];
        if (id === 's-collectionId' && value && !Array.from(el.options).some(opt => opt.value === value)) {
            el.add(new Option(t("Previously selected collection"), value));
        }
        el.value = value;
    }
    for (const name of RADIO_NAMES) {
        const val = s[name] ?? DEFAULTS[name];
        document.querySelectorAll(`input[name="${name}"]`).forEach(inp => {
            inp.checked = (inp.value === val);
        });
    }
    for (const [id, key] of Object.entries(TOGGLE_MAP)) {
        const el = document.getElementById(id);
        if (el) el.checked = !!s[key];
    }
    for (const [id, key] of Object.entries(TEXTAREA_MAP)) {
        const el = document.getElementById(id);
        if (el) el.value = s[key] ?? '';
    }

    const types = Array.isArray(s.quizQuestionTypes) && s.quizQuestionTypes.some(type => DEFAULTS.quizQuestionTypes.includes(type))
        ? s.quizQuestionTypes : DEFAULTS.quizQuestionTypes;
    for (const option of document.querySelectorAll('[name="quizType"]')) {
        option.checked = types.includes(Number(option.value));
    }
    updateReportPromptHint();
}

async function refreshCollections() {
    const select = document.getElementById('s-collectionId');
    const status = document.getElementById('collection-load-status');
    if (!select) return;

    const selectedId = select.value;
    select.disabled = true;
    if (status) status.textContent = t("Loading collections...");

    try {
        const response = await chrome.runtime.sendMessage({ type: 'LIST_COLLECTIONS' });
        if (!response?.ok) throw new Error(response?.message || 'Could not load collections');

        select.replaceChildren(new Option(t("No collection"), ''));
        for (const collection of response.collections || []) {
            const emoji = collection.emoji ? `${collection.emoji} ` : '';
            const count = Array.isArray(collection.notebookIds) ? collection.notebookIds.length : 0;
            const option = new Option(`${emoji}${collection.name} (${count})`, collection.id);
            option.dir = 'auto';
            select.add(option);
        }

        if (selectedId && !Array.from(select.options).some(opt => opt.value === selectedId)) {
            select.add(new Option(t("Previously selected collection (unavailable)"), selectedId));
        }
        select.value = selectedId;
        if (status) {
            const count = response.collections?.length || 0;
            status.textContent = count
                ? t('Collections available: $1.', [count])
                : t("No collections found. Create one in Gemini Notebook first.");
        }
    } catch (error) {
        select.replaceChildren(new Option(t("No collection"), ''));
        if (selectedId) {
            select.add(new Option(t("Previously selected collection (could not refresh)"), selectedId));
            select.value = selectedId;
        }
        if (status) {
            status.textContent = t('Could not load collections. Open Gemini Notebook and check your sign-in.');
            if (error?.message) {
                const details = document.createElement('details');
                const summary = document.createElement('summary');
                summary.textContent = t('Details');
                const diagnostic = document.createElement('div');
                diagnostic.textContent = error.message;
                details.append(summary, diagnostic);
                status.append(details);
            }
        }
    } finally {
        select.disabled = false;
    }
}

async function saveSettings() {
    const s = {};
    for (const [id, key] of Object.entries(SELECT_MAP)) {
        const el = document.getElementById(id);
        if (el) s[key] = el.value;
    }
    for (const name of RADIO_NAMES) {
        const checked = document.querySelector(`input[name="${name}"]:checked`);
        if (checked) s[name] = checked.value;
    }
    for (const [id, key] of Object.entries(TOGGLE_MAP)) {
        const el = document.getElementById(id);
        if (el) s[key] = el.checked;
    }
    for (const [id, key] of Object.entries(TEXTAREA_MAP)) {
        const el = document.getElementById(id);
        if (el) s[key] = el.value.trim();
    }

    s.quizQuestionTypes = [...document.querySelectorAll('[name="quizType"]:checked')].map(input => Number(input.value)).sort();
    const current = ((await chrome.storage.local.get('userSettings')).userSettings) || {};
    const settings = { ...current, ...s };
    await chrome.storage.local.set({ userSettings: settings });
    updateArtifactSummary(settings);
    return settings;
}

let summarySettings;
function renderTiming() {
    const prompt = document.getElementById('later-option');
    if (!prompt || !summarySettings) return;
    const choice = document.getElementById('generate-later');
    const multi = contentEl.dataset.renderMode === 'papers' && paperView;
    const singleNotebook = !multi || multi.mode === 'one' || multi.selected.size === 1;
    const allowed = singleNotebook && supportsLater(summarySettings);
    const limited = selectedArtifacts(summarySettings).some(type => actionLimited(usageSnapshot, type));
    // Expiry of the usage meter must never switch a checked request to immediate.
    if (!allowed) choice.checked = false;
    prompt.hidden = !limited && !choice.checked;
    choice.disabled = !allowed || prompt.hidden;
    choice.parentElement.hidden = !allowed;
    const help = document.getElementById('later-help');
    const text = allowed ? t('Limit reached. Gemini Notebook schedules all selected artifacts. This may take hours.')
        : t('Generate later requires one notebook without mind maps or data tables.');
    if (help.textContent !== text) help.textContent = text;
    const button = contentEl.querySelector('.btn-generate');
    if (!button || button.disabled) return;
    if (choice.checked) {
        button.dataset.immediate ||= button.textContent;
        const label = t('Create notebook and generate later');
        if (button.textContent !== label) button.textContent = label;
    } else if (button.dataset.immediate) {
        button.textContent = button.dataset.immediate;
        delete button.dataset.immediate;
    }
}

function resetTiming() {
    const option = document.getElementById('generate-later');
    if (option) option.checked = false;
    renderTiming();
}

contentEl.addEventListener('change', event => {
    if (event.target.id === 'generate-later') renderTiming();
});

// Shows which artifacts a new job will request, next to the start button.
function artifactSummaryHtml() {
    return '<button type="button" class="artifact-summary" id="artifact-summary" aria-controls="settings-panel"><span></span><b>' +
        escapeHtml(t('Change')) + '</b></button>' +
        '<div class="later-option" id="later-option" hidden><label><input type="checkbox" id="generate-later" aria-describedby="later-help">' +
        escapeHtml(t('Generate later for this notebook')) + '</label><p class="s-help" id="later-help"></p></div>';
}

async function updateArtifactSummary(saved) {
    const settings = { ...DEFAULTS, ...(saved || (await chrome.storage.local.get('userSettings')).userSettings) };
    const button = document.getElementById('artifact-summary');
    if (!button) return;
    const types = selectedArtifacts(settings);
    if (summarySettings && types.join() !== selectedArtifacts(summarySettings).join()) resetTiming();
    summarySettings = settings;
    renderTiming();
    const names = types.map(type => {
        const label = artifactLabel(type).replace(/^[^\p{L}\p{N}]+/u, '');
        const length = { short: 'Short', default: 'Default', long: 'Long' }[settings.audioLength] || 'Long';
        return type === 'audio' ? `${label} (${t(length)})` : label;
    });
    const language = [...document.getElementById('s-language').options].find(option => option.value === settings.language)?.textContent || settings.language;
    const showLanguage = types.some(type => type !== 'mind_map');
    const compact = names.slice(0, 2).join(' · ') + (names.length > 2 ? ' +' + (names.length - 2) : '');
    button.querySelector('span').textContent = [compact, showLanguage && language].filter(Boolean).join(' · ');
    button.title = [names.join(', '), showLanguage && language].filter(Boolean).join(' · ');
    button.setAttribute('aria-label', t('Change') + ' · ' + button.title);
}

// Returns true if at least one artifact toggle is checked
function hasAtLeastOneArtifact() {
    return ARTIFACT_TOGGLE_IDS.some(id => {
        const el = document.getElementById(id);
        return el && el.checked;
    });
}

function showArtifactWarning(show) {
    const w = document.getElementById('artifact-warning');
    if (w) w.style.display = show ? 'block' : 'none';
}

// Sub-option visibility is handled by section collapse (.expanded class).
// No per-artifact sub-opts hiding needed.

function updateReportPromptHint() {
    const formatEl = document.querySelector('input[name="reportFormat"]:checked');
    const hint = document.getElementById('report-prompt-required');
    if (hint) hint.style.display = (formatEl && formatEl.value === 'custom') ? 'inline' : 'none';
}

// =========================================================================
// Section collapse/expand -- handled by addEventListener, not inline onclick
// =========================================================================

function initSectionHeaders() {
    document.querySelectorAll('.s-section-header').forEach(header => {
        const section = header.closest('.s-section');
        const content = section?.querySelector('.s-section-content');
        // Mind Map has no collapsible content.
        if (!section || !content) return;
        content.id ||= `${section.id}-content`;
        header.setAttribute('role', 'button');
        header.setAttribute('tabindex', '0');
        header.setAttribute('aria-controls', content.id);
        header.setAttribute('aria-expanded', String(section.classList.contains('expanded')));

        const toggleSection = () => {
            const expanding = !section.classList.contains('expanded');
            section.classList.toggle('expanded', expanding);
            header.setAttribute('aria-expanded', String(expanding));
            const arrow = header.querySelector('.s-section-arrow');
            if (arrow && arrow.style.visibility !== 'hidden') {
                arrow.textContent = expanding ? '▾' : '▸';
            }
        };
        header.addEventListener('click', (e) => {
            // Clicking the toggle label/input must NOT trigger expand/collapse.
            if (e.target.closest('.s-header-toggle')) return;
            toggleSection();
        });
        header.addEventListener('keydown', (e) => {
            if (e.target.closest('.s-header-toggle') || !['Enter', ' '].includes(e.key)) return;
            e.preventDefault();
            toggleSection();
        });
    });
}

// =========================================================================
// Gear panel toggle
// =========================================================================

let settingsOpen = false;
let listenersWired = false;

const gear = document.getElementById('btn-gear');
const panel = document.getElementById('settings-panel');
let settingsTrigger = gear;

function closeSettings() {
    settingsOpen = false;
    panel.classList.remove('open', 'artifact-view');
    gear.classList.remove('active');
    gear.setAttribute('aria-expanded', 'false');
    (settingsTrigger.isConnected ? settingsTrigger : gear).focus();
}

async function openSettings(trigger) {
    if (settingsOpen) return;
    settingsOpen = true;
    settingsTrigger = trigger;
    const artifacts = trigger !== gear;
    panel.classList.toggle('artifact-view', artifacts);
    panel.classList.add('open');
    gear.classList.add('active');
    gear.setAttribute('aria-expanded', 'true');
    if (!listenersWired) {
        initSectionHeaders();
        wireSettingsListeners();
        listenersWired = true;
    }
    panel.querySelector('.settings-inner').scrollTop = 0;
    await loadSettings();
    if (!settingsOpen || settingsTrigger !== trigger) return;
    if (artifacts) {
        // The shortcut starts with the complete list. The gear retains the full layout.
        panel.querySelectorAll('.s-section.expanded .s-section-header').forEach(header => header.click());
        document.getElementById('s-language').focus({ preventScroll: true });
    } else {
        await refreshCollections();
    }
}

gear.addEventListener('click', () => {
    if (settingsOpen) closeSettings();
    else void openSettings(gear);
});

function wireSettingsListeners() {
    // Selects
    for (const id of Object.keys(SELECT_MAP)) {
        document.getElementById(id)?.addEventListener('change', saveSettings);
    }
    document.getElementById('btn-refresh-collections')?.addEventListener('click', refreshCollections);
    // Radios
    for (const name of RADIO_NAMES) {
        document.querySelectorAll(`input[name="${name}"]`).forEach(inp => {
            inp.addEventListener('change', () => {
                saveSettings();
                if (name === 'reportFormat') updateReportPromptHint();
            });
        });
    }
    for (const choice of document.querySelectorAll('[name="quizType"]')) {
        choice.addEventListener('change', async () => {
            const empty = !document.querySelector('[name="quizType"]:checked');
            if (empty) choice.checked = true;
            document.getElementById('question-warning').hidden = !empty;
            if (!empty) await saveSettings();
        });
    }
    // Artifact toggles -- validate at-least-1 on change
    for (const id of ARTIFACT_TOGGLE_IDS) {
        document.getElementById(id)?.addEventListener('change', async function () {
            if (!hasAtLeastOneArtifact()) {
                this.checked = true;
                showArtifactWarning(true);
                setTimeout(() => showArtifactWarning(false), 3000);
            } else {
                showArtifactWarning(false);
            }
            if (id === 's-generateQuiz') {
                const quiz = document.getElementById('sec-quiz');
                if (this.checked !== quiz.classList.contains('expanded')) quiz.querySelector('.s-section-header').click();
                document.getElementById('question-warning').hidden = true;
                if (this.checked) quiz.querySelector('.question-options').scrollIntoView({ block: 'nearest' });
            }
            await saveSettings();
        });
    }
    // Non-artifact toggles (chime, auto-open) -- no validation needed
    ['s-notificationEnabled', 's-chimeEnabled', 's-autoOpenNotebook', 's-useSourceTitleForNotebook', 's-pageTextFallback'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', saveSettings);
    });
    // Textareas (debounced)
    for (const id of Object.keys(TEXTAREA_MAP)) {
        let timer;
        document.getElementById(id)?.addEventListener('input', () => {
            clearTimeout(timer);
            timer = setTimeout(saveSettings, 600);
        });
    }

    // Save & Close button
    document.getElementById('btn-save-close')?.addEventListener('click', async () => {
        await saveSettings();
        closeSettings();
    });
}

// =========================================================================
// Init
// =========================================================================

async function init() {
    void chrome.runtime.sendMessage({ type: 'GET_USAGE' }).then(result => { usageSnapshot = result?.usage || null; renderUsage(); }).catch(() => {});
    await detectAndRender();
    try { await refreshQueue(); } catch (error) { showError(error.message); }
    startPolling();
}

// =========================================================================
// PDF Detection
// =========================================================================

function cleanDetectedTitle(value) {
    if (typeof value !== 'string') return null;
    const title = value.replace(/\s+/g, ' ').trim()
        .replace(/^\[[\d.]+(?:v\d+)?\]\s*/, '')
        .replace(/\s*[|\-]\s*arXiv(?:\.org)?\s*$/i, '')
        .trim();
    return title && !/^untitled$/i.test(title) ? title.substring(0, 300) : null;
}

async function detectSourceTitleFromTab(tab) {
    if (!tab?.id) return null;
    try {
        const result = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: inspectPaperPage });
        return result?.[0]?.result?.sourceTitle || null;
    } catch { return null; }
}

async function detectAndRender() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url) { renderNoPdf(); return; }
    try {
        const injected = await chrome.scripting.executeScript({
            target: { tabId: tab.id }, func: inspectPaperPage, args: [null, null, true],
        });
        const result = injected?.[0]?.result;
        if (result && directDetectionMatchesTab(result, tab)) {
            if (result.isPdf) renderDetection(result);
            else renderNoPdf();
            return;
        }
    } catch { /* Chrome's PDF viewer can prohibit page injection. */ }
    const url = tab.url;
    if (/\.pdf(?:[?#]|$)/i.test(url) || /^https?:\/\/arxiv\.org\/pdf\//i.test(url)) {
        renderDetection({ isPdf: true, pdfUrl: url, pageUrl: url,
            source: /arxiv\.org/.test(url) ? 'arxiv_pdf' : 'direct_pdf_url',
            pdfEvidence: /arxiv\.org/.test(url) ? 'arxiv_pdf' : null, sourceTitle: null });
        return;
    }
    renderNoPdf();
}

// =========================================================================
// Rendering
// =========================================================================

let paperView = null;
async function renderPaperSelection(data) {
    selectedRunId = null;
    lastProgressSignature = null;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const key = 'paper-selection:' + tab.id + ':' + data.pageUrl;
    const saved = (await chrome.storage.session.get(key))[key];
    const preferences = await chrome.storage.local.get('notebookMode');
    const primary = data.candidates.filter(item => item.featured && !item.supplementary);
    const selected = new Set(saved?.selected || (primary.length === 1 ? [primary[0].id] : []));
    const view = { key, data, selected, mode: preferences.notebookMode || 'separate', title: saved?.title || data.sourceTitle || '', context: saved?.context || false, requests: saved?.requests || {} };
    paperView = view;
    const e = escapeHtml;
    contentEl.innerHTML = '<div class="paper-heading"><strong>' + e(t('Papers on this page')) + '</strong><span id="paper-count"></span></div>' +
        '<div class="paper-tools"><button id="paper-all">' + e(t('Select all')) + '</button><button id="paper-clear">' + e(t('Clear')) + '</button></div>' +
        '<div class="paper-list">' + data.candidates.map(item => '<div class="paper-row"><input type="checkbox" id="candidate-' + e(item.id) + '" data-candidate="' + e(item.id) + '"><label for="candidate-' + e(item.id) + '">' +
            (item.featured && primary.length === 1 ? '<small>' + e(t('Featured paper')) + '</small>' : '') +
            '<bdi dir="auto" data-paper-title="' + e(item.id) + '">' + e(item.sourceTitle) + '</bdi><small dir="auto">' + e(item.supplementary ? t('Supplement') : item.arxivId || new URL(item.pdfUrl).hostname) + '</small></label>' +
            '<a target="_blank" rel="noopener" aria-label="' + e(t('Open paper')) + '" href="' + e(item.pageUrl === data.pageUrl ? item.pdfUrl : item.pageUrl) + '">↗</a></div>').join('') + '</div>' +
        '<div class="paper-mode"><span>' + e(t('Create notebooks')) + '</span><div role="radiogroup" aria-label="' + e(t('Create notebooks')) + '">' +
        ['separate', 'one'].map(mode => '<label><input type="radio" name="paper-mode" value="' + mode + '"><span>' + e(t(mode === 'one' ? 'One notebook' : 'One per paper')) + '</span></label>').join('') + '</div></div>' +
        '<div id="paper-combined"><label for="paper-title">' + e(t('Notebook title')) + '</label><input id="paper-title" dir="auto" maxlength="300"><label><input type="checkbox" id="paper-context">' + e(t('Include this webpage as context')) + '</label></div>' +
        artifactSummaryHtml() + '<button class="btn-generate" id="paper-add"></button><p id="paper-feedback" role="status"></p>' +
        '<div class="paper-tools paper-actions"><button id="paper-webpage">' + e(t('Use this webpage')) + '</button><button id="paper-auto">' + e(t('Detect automatically on this site')) + '</button><button id="paper-titles">' + e(t('Get titles from arXiv')) + '</button></div>';
    contentEl.dataset.renderMode = 'papers';
    updateArtifactSummary();
    const el = id => document.getElementById(id);
    el('paper-title').value = view.title;
    el('paper-context').checked = view.context;
    const save = () => chrome.storage.session.set({ [key]: { selected: [...selected], title: view.title, context: view.context, requests: view.requests } });
    const update = () => {
        const one = view.mode === 'one';
        el('paper-combined').hidden = !one;
        el('paper-webpage').hidden = one;
        contentEl.querySelectorAll('[data-candidate]').forEach(box => box.checked = selected.has(box.dataset.candidate));
        contentEl.querySelectorAll('[name="paper-mode"]').forEach(radio => radio.checked = radio.value === view.mode);
        const count = selected.size + (one && view.context ? 1 : 0);
        el('paper-count').textContent = t('$1 of $2 selected', [selected.size, data.candidates.length + (data.truncated ? '+' : '')]);
        delete el('paper-add').dataset.immediate;
        el('paper-add').textContent = one ? (count === 1 ? t('Create notebook with one source') : t('Create notebook with $1 sources', [count])) : (selected.size === 1 ? t('Create one notebook') : t('Create $1 notebooks', [selected.size]));
        el('paper-add').disabled = !!view.busy || !count || count > 20 || (one && !view.title.trim());
        renderTiming();
        save().catch(console.warn);
    };
    contentEl.querySelectorAll('[data-candidate]').forEach(box => box.onchange = () => { resetTiming(); box.checked ? selected.add(box.dataset.candidate) : selected.delete(box.dataset.candidate); update(); });
    contentEl.querySelectorAll('[name="paper-mode"]').forEach(radio => radio.onchange = () => { resetTiming(); view.mode = radio.value; chrome.storage.local.set({ notebookMode: view.mode }); update(); });
    el('paper-all').onclick = () => { resetTiming(); data.candidates.forEach(item => selected.add(item.id)); update(); };
    el('paper-clear').onclick = () => { resetTiming(); selected.clear(); update(); };
    el('paper-title').oninput = () => { view.title = el('paper-title').value; update(); };
    el('paper-context').onchange = () => { resetTiming(); view.context = el('paper-context').checked; update(); };
    el('paper-webpage').onclick = () => startPipeline(data.pageUrl, data.pageUrl, 'webpage', data.sourceTitle);
    el('paper-auto').onclick = async () => {
        const origin = new URL(data.pageUrl).origin + '/*';
        if (!await chrome.permissions.request({ origins: [origin] })) return;
        const result = await chrome.runtime.sendMessage({ type: 'ENABLE_PAPER_DETECTION', origin, tabId: tab.id });
        if (!result?.ok) { showError(result?.message || 'Site access is required.'); return; }
        el('paper-feedback').textContent = t('Automatic detection enabled for this site.');
    };
    const loadTitles = async (requestAccess = true) => {
        if (requestAccess && !await chrome.permissions.request({ origins: ['https://arxiv.org/*'] })) return;
        if (!requestAccess && !await chrome.permissions.contains({ origins: ['https://arxiv.org/*'] })) return;
        el('paper-titles').disabled = true;
        const results = await chrome.runtime.sendMessage({ type: 'PAPER_TITLES', ids: data.candidates.filter(item => item.arxivId).slice(0, 10).map(item => item.arxivId) });
        if (paperView !== view) return;
        for (const item of data.candidates) if (results?.titles?.[item.arxivId]) {
            item.sourceTitle = results.titles[item.arxivId];
            const title = [...contentEl.querySelectorAll('[data-paper-title]')].find(node => node.dataset.paperTitle === item.id);
            if (title) title.textContent = item.sourceTitle;
        }
        el('paper-titles').disabled = false;
    };
    el('paper-titles').onclick = () => loadTitles().catch(() => {});
    loadTitles(false).catch(() => {});
    el('paper-add').onclick = async () => {
        if (view.busy) return;
        view.busy = true;
        el('paper-add').disabled = true;
        const sources = data.candidates.filter(item => selected.has(item.id)).map(item => ({ ...item, sourceType: 'pdf' }));
        if (view.mode === 'one' && view.context) sources.push({ pdfUrl: data.pageUrl, pageUrl: data.pageUrl, sourceTitle: data.sourceTitle, sourceType: 'webpage' });
        let accepted = 0;
        try {
            const messages = view.mode === 'one' ? [{ ...sources[0], sources, notebookTitle: view.title, sourceTitle: view.title }] : sources;
            for (const message of messages) {
                const requestKey = JSON.stringify([view.mode, message.sources?.map(item => item.pdfUrl) || message.pdfUrl]);
                view.requests[requestKey] ||= crypto.randomUUID();
                await save();
                const response = await enqueueRequest({ type: 'START_PIPELINE', ...message, requestId: view.requests[requestKey] });
                if (!response?.ok) throw new Error(response?.message || 'Could not save job.');
                accepted++;
                if (view.mode === 'separate') { selected.delete(message.id); await save(); }
            }
            selected.clear(); view.context = false; el('paper-context').checked = false; update();
            el('paper-feedback').textContent = (accepted === 1 ? t('One job saved in queue') : t('$1 jobs saved in queue', [accepted]));
            await refreshQueue();
        } catch (error) { el('paper-feedback').textContent = (accepted === 1 ? t('One job saved in queue') : t('$1 jobs saved in queue', [accepted])) + '. ' + error.message; }
        finally { view.busy = false; if (paperView === view) update(); }
    };
    update();
}

function renderDetection(data) {
    if (data.candidates?.length > 1) { renderPaperSelection(data); return; }
    lastProgressSignature = null;
    delete contentEl.dataset.renderMode;
    const truncated = data.pdfUrl.length > 80 ? data.pdfUrl.substring(0, 77) + '...' : data.pdfUrl;
    const sourceLabel = {
        direct_pdf_url: 'Direct PDF', pdf_content_type: 'PDF document',
        citation_pdf_url: 'Publisher PDF', publisher_pdf: 'Publisher PDF', pdf_link: 'Article PDF', embedded_pdf: 'Embedded PDF viewer',
        arxiv_abstract: 'arXiv abstract page', arxiv_pdf: 'arXiv PDF',
        arxiv_link: 'arXiv PDF link', page_link: 'PDF link on page',
        direct_url: 'Direct PDF URL', local_file: 'Local file',
    }[data.source] || 'PDF document';

    const isUploadRequired = typeof data.pdfUrl === 'string' && !/^https?:\/\//i.test(data.pdfUrl);
    const titleHtml = data.sourceTitle ? `<div class="pdf-title" dir="auto">${escapeHtml(data.sourceTitle)}</div>` : '';

    if (isUploadRequired) {
        contentEl.innerHTML = `
    <div class="pdf-info">
      <div class="label">${escapeHtml(t("Detected Local PDF"))}</div>
      ${titleHtml}
      <div class="pdf-url">${escapeHtml(truncated)}</div>
      <div class="pdf-source">${escapeHtml(t(sourceLabel))}</div>
    </div>
    ${artifactSummaryHtml()}
    <button class="btn-generate" id="btn-upload-start">${escapeHtml(t('Create notebook'))}</button>
    <button class="btn-secondary" id="btn-upload-other">${escapeHtml(t("Choose a different PDF"))}</button>`;
        document.getElementById('btn-upload-start').addEventListener('click', () => startPipelineFromCurrentTabPdf(data.pageUrl || data.pdfUrl));
        document.getElementById('btn-upload-other').addEventListener('click', () => promptForPdfUpload(data.pageUrl || data.pdfUrl));
        updateArtifactSummary();
        return;
    }

    contentEl.innerHTML = `
    <div class="pdf-info">
      <div class="label">${escapeHtml(t("Detected PDF"))}</div>
      ${titleHtml}
      <div class="pdf-url">${escapeHtml(truncated)}</div>
      <div class="pdf-source">${escapeHtml(t(sourceLabel))}</div>
    </div>
    ${artifactSummaryHtml()}
    <button class="btn-generate" id="btn-start">${escapeHtml(t('Create notebook'))}</button>
    ${/^https?:\/\//i.test(data.pageUrl || '') ? `<div class="paper-tools paper-actions">${data.pageUrl !== data.pdfUrl ? `<button id="single-paper-webpage">${escapeHtml(t('Use this webpage'))}</button>` : ''}<button id="single-paper-auto">${escapeHtml(t('Detect automatically on this site'))}</button></div><div id="single-paper-feedback" role="status"></div>` : ''}`;
    updateArtifactSummary();
    document.getElementById('btn-start').addEventListener('click', () =>
        startPipeline(data.pdfUrl, data.pageUrl, 'pdf', data.sourceTitle, data.pdfEvidence || data.source, data.paywalled)
            .catch(error => showError(error.message))
    );
    document.getElementById('single-paper-webpage')?.addEventListener('click', () =>
        startPipeline(data.pageUrl, data.pageUrl, 'webpage', data.sourceTitle).catch(error => showError(error.message)));
    document.getElementById('single-paper-auto')?.addEventListener('click', async () => {
        try {
            const origin = new URL(data.pageUrl).origin + '/*';
            if (!await chrome.permissions.request({ origins: [origin] })) return;
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            const result = await chrome.runtime.sendMessage({ type: 'ENABLE_PAPER_DETECTION', origin, tabId: tab.id });
            if (!result?.ok) throw new Error(result?.message || 'Site access is required.');
            document.getElementById('single-paper-feedback').textContent = t('Automatic detection enabled for this site.');
        } catch (error) { showError(error.message); }
    });
}

function renderNoPdf() {
    lastProgressSignature = null;
    delete contentEl.dataset.renderMode;
    contentEl.innerHTML = `
    <div class="no-pdf">
      ${escapeHtml(t("No PDF detected on this page."))}
      <span style="font-size:11px; color:var(--text-dim)">${escapeHtml(t("You can still try importing this page URL directly."))}</span>
    </div>
    ${artifactSummaryHtml()}
    <button class="btn-generate" id="btn-start-url">${escapeHtml(t('Create notebook from page'))}</button>
    <button class="btn-secondary" id="btn-upload-manual">${escapeHtml(t("Upload local PDF"))}</button>`;
    document.getElementById('btn-start-url').addEventListener('click', startPipelineFromCurrentPageUrl);
    document.getElementById('btn-upload-manual').addEventListener('click', () => promptForPdfUpload(null));
    updateArtifactSummary();
}

function errorHtml(detail, summary = errorSummary(detail)) {
    return `<div class="pipeline-error-box" role="alert">${escapeHtml(summary)}</div>
      ${detail !== summary ? `<details class="workflow-details"><summary>${escapeHtml(t("Details"))}</summary><div class="step-detail">${escapeHtml(detail)}</div></details>` : ''}`;
}

function showError(detail) {
    document.getElementById('popup-error')?.remove();
    const box = document.createElement('div');
    box.id = 'popup-error';
    box.innerHTML = errorHtml(String(detail));
    contentEl.append(box);
}

function renderProgress(state) {
    if (!state) return;
    const renderSignature = JSON.stringify([state, pageTextChoices.has(state.runId)]);
    if (contentEl.dataset.renderMode === 'progress' && renderSignature === lastProgressSignature) return;
    const restore = rememberFocus(contentEl);
    const openDetails = new Set([...contentEl.querySelectorAll('details[open]')].map(el => el.querySelector('summary')?.textContent));
    const currentStepIndex = STEPS.findIndex(s => s.keys.includes(state.status === 'error' ? state.failedStep || state.step : state.step));

    const stepsHtml = STEPS.map((step, idx) => {
        let cls = 'pending', content = idx + 1;
        if (state.status === 'error' && idx === currentStepIndex) { cls = 'error'; content = '!'; }
        else if (state.status === 'stopped' && idx === currentStepIndex) { cls = 'stopped'; content = '■'; }
        else if (idx < currentStepIndex || state.step === 'done') { cls = 'done'; content = '✓'; }
        else if (idx === currentStepIndex && state.status !== 'handed_off' &&
            (state.step !== 'wait_artifacts' || hasJobActivity(state))) { cls = 'active'; content = '●'; }
        const detail = idx === currentStepIndex && state.status !== 'error' && state.step !== 'wait_pdf_access' ? progressDetail(state) : '';
        return `
      <div class="pipeline-step">
        <div class="step-indicator ${cls}">${content}</div>
        <div class="step-content">
          <div class="step-name">${step.emoji} ${escapeHtml(step.label)}</div>
          ${detail ? `<div class="step-detail">${escapeHtml(detail)}</div>` : ''}
        </div>
      </div>`;
    }).join('');

    const titleHtml = state.notebookTitle ? `
    <div class="notebook-title-bar">
      <span class="nb-icon">📓</span>
      <div>
        <div class="nb-label">${escapeHtml(t("Notebook title"))}</div>
        <div class="nb-title" dir="auto" title="${escapeHtml(state.notebookTitle)}">${escapeHtml(state.notebookTitle)}</div>
      </div>
    </div>` : '';

    const collection = state.collectionAssignment;
    const collectionStatus = collection?.status === 'completed'
        ? escapeHtml(t('Added to $1', ['$1'])).replace('$1', () => `<bdi dir="auto">${escapeHtml(collection.name || t('collection'))}</bdi>`)
        : '';
    const collectionHtml = collection?.status === 'completed' ? `
    <div class="collection-status success">🗂 ${collectionStatus}</div>`
        : collection?.status === 'failed' ? `
    <div class="collection-status warning">⚠️ ${escapeHtml(t('Collection assignment failed.'))}${collection.error ? `<details><summary>${escapeHtml(t('Details'))}</summary>${escapeHtml(collection.error)}</details>` : ''}</div>`
            : '';

    let bottomHtml = state.connectionError ? errorHtml(state.connectionError.message) : '';
    const outcomes = state.tasks || [];
    const partial = outcomes.some(task => task.status !== 'completed');
    if (partial && ['completed', 'error', 'handed_off'].includes(state.status)) {
        bottomHtml += '<ul class="result-list">' + outcomes.map(task =>
            '<li class="' + (task.status === 'completed' ? 'ready' : '') + '"><span>' +
            escapeHtml(artifactLabel(task.type)) + '</span><b>' + escapeHtml(taskStatusLabel(task)) + '</b></li>').join('') + '</ul>';
        if (outcomes.some(task => task.type === 'data_table' && task.code === 'RPC_REJECTED' && task.rpcCode === 3)) {
            bottomHtml += '<p class="s-help">' + escapeHtml(t('Data tables may be unavailable. Ask for CSV in notebook chat instead.')) + '</p>';
        }
    }
    if (state.notebookUrl) {
        bottomHtml += `<a class="notebook-link" href="${escapeHtml(state.notebookUrl)}" target="_blank" rel="noopener noreferrer">📓 ${escapeHtml(t("Open in Gemini Notebook"))}</a>`;
    }
    if (state.status === 'completed') {
        const tasks = state.tasks || [];
        const totalCount = tasks.length;
        const completedCount = tasks.filter(t => t.status === 'completed').length;
        const failedCount = tasks.filter(t => t.status === 'failed').length;
        const summaryMsg = totalCount === 0
            ? t("Source imported. No artifacts requested.")
            : failedCount > 0
            ? t('$1/$2 artifacts ready ($3 failed).', [completedCount, totalCount, failedCount])
            : t('Artifacts ready: $1!', [completedCount]);
        bottomHtml += `
      <div class="completed-box${partial ? ' partial' : ''}">
        ${partial ? '' : '<div class="icon" aria-hidden="true">🎉</div>'}
        <div class="msg">${escapeHtml(summaryMsg)}</div>
      </div>`;
    }
    if (state.status === 'error') {
        bottomHtml += errorHtml(state.error || state.stepDetail || 'The workflow stopped.', generationLimitSummary(state.tasks, state.usageResetAt) || errorSummary(state.error || state.stepDetail));
    }
    if (state.status !== 'error' && generationLimitSummary(state.tasks)) {
        bottomHtml += `<div class="pipeline-error-box" role="status">${escapeHtml(generationLimitSummary(state.tasks, state.usageResetAt))}</div>`;
    }
    if (state.notebookDeletedAt) {
        bottomHtml += `<p class="handoff-note" role="status">${escapeHtml(t('Notebook deleted from Gemini Notebook.'))}</p>`;
    }
    if ((state.tasks || []).length && (['completed', 'handed_off'].includes(state.status) || state.tasks.some(task => task.error))) {
        bottomHtml += `<details class="workflow-details"><summary>${escapeHtml(t('Artifact details'))}</summary>${state.tasks.map(task =>
            `<div class="step-detail">${escapeHtml(artifactLabel(task.type))} · ${escapeHtml(taskStatusLabel(task))}${artifactMetadataText(task) ? ` · <bdi>${escapeHtml(artifactMetadataText(task))}</bdi>` : ''}${task.error ? `<div>${escapeHtml(task.error)}</div>` : ''}</div>`
        ).join('')}</details>`;
    }
    const hint = handoffMessage(state);
    if (hint && state.status !== 'completed' && (state.status === 'handed_off' || !generationLimitSummary(state.tasks)) &&
        !state.uploadUnconfirmed && state.failure?.code !== 'PDF_UPLOAD_REJECTED') {
        bottomHtml += `<p class="handoff-note" role="status">${escapeHtml(hint)}</p>`;
    }
    if (state.status === 'running' && state.step === 'wait_pdf_access') {
        bottomHtml += `${pdfWaitReason(state) === 'permission' ? `<button class="btn-generate" id="btn-resume-pdf">${escapeHtml(t("Allow download and continue"))}</button>` : ''}
          <button class="btn-secondary" id="btn-fallback-file">${escapeHtml(t("Upload PDF and continue"))}</button>
          ${state.stepDetail ? `<details class="workflow-details"><summary>${escapeHtml(t("Download details"))}</summary><div class="step-detail">${escapeHtml(state.stepDetail)}</div></details>` : ''}`;
    }
    if (state.sources) {
        bottomHtml += '<details class="workflow-details"><summary>' + escapeHtml(t('Selected sources')) + '</summary>' + state.sources.map(item => '<div class="step-detail"><bdi dir="auto">' + escapeHtml(item.sourceTitle || item.pdfUrl) + '</bdi> · ' + escapeHtml(t(item.status === 'ready' ? 'Ready' : item.status === 'skipped' ? 'Skipped' : item.status === 'failed' ? 'Failed' : 'Waiting')) + '</div>').join('') + '</details>';
        if (['wait_source_choice', 'wait_pdf_access'].includes(state.step)) bottomHtml += '<button class="btn-secondary" id="skip-source">' + escapeHtml(t('Skip this source and continue')) + '</button>';
    }
    bottomHtml += '<div class="job-actions">' + pageTextActions(state) + cancellationActions(state) + '</div>';
    bottomHtml += `<button class="btn-secondary" id="btn-reset">${escapeHtml(t('Add another paper'))}</button>`;

    contentEl.innerHTML = `
    <div class="pdf-info">
      <div class="label">${escapeHtml(t("Source"))}</div>
      <div class="pdf-url">${escapeHtml((state.pdfUrl || '').substring(0, 80))}</div>
    </div>
    ${titleHtml}
    ${collectionHtml}
    ${state.failedUrlSourceId ? `<details class="workflow-details"><summary>${escapeHtml(t("Source replacement"))}</summary><div class="step-detail">${escapeHtml(t("Upload fallback uses this notebook. The failed URL source is kept. Artifacts use the replacement PDF."))}</div></details>` : ''}
    ${['completed', 'queued', 'stopped', 'handed_off'].includes(state.status)
        ? `${bottomHtml}<details class="workflow-details"><summary>${escapeHtml(t("Workflow details"))}</summary><div class="pipeline">${stepsHtml}</div></details>`
        : `<div class="pipeline">${stepsHtml}</div>${bottomHtml}`}`;
    document.getElementById('skip-source')?.addEventListener('click', async event => {
        event.currentTarget.disabled = true;
        const result = await chrome.runtime.sendMessage({ type: 'CONTINUE_COMBINED_SOURCES', runId: state.runId, sourceIndex: state.sourceIndex });
        if (!result?.ok) showError(result?.message);
        await refreshQueue();
    });
    wireCancellation(contentEl);
    wirePageText(contentEl);
    contentEl.dataset.renderMode = 'progress';
    lastProgressSignature = renderSignature;
    updateQueueGuidance();

    contentEl.querySelectorAll('details').forEach(el => {
        el.open = openDetails.has(el.querySelector('summary')?.textContent);
    });

    restore();
    document.getElementById('btn-reset')?.addEventListener('click', async () => {
        selectedRunId = null;
        await detectAndRender();
        updateQueueGuidance();
        document.getElementById('artifact-summary')?.focus();
    });
    document.getElementById('btn-abort')?.addEventListener('click', () => abortPipeline(state.runId));
    document.getElementById('btn-resume-pdf')?.addEventListener('click', () => allowFallbackDownload(state));
    document.getElementById('btn-fallback-file')?.addEventListener('click', () => selectFallbackPdf(state.runId));
    document.getElementById('btn-delete-notebook')?.addEventListener('click', () => confirmNotebookCleanup(state.runId));
}

async function confirmNotebookCleanup(runId) {
    const button = document.getElementById('btn-delete-notebook');
    if (button) button.disabled = true;
    try {
        const check = await chrome.runtime.sendMessage({ type: 'CHECK_NOTEBOOK_CLEANUP', runId });
        if (!check?.ok) throw new Error(check?.message || 'Could not inspect this notebook.');
        const detail = t('This notebook has $1 source(s) and $2 failed artifact(s).', [check.sourceCount, check.failedArtifactCount]);
        if (!confirm(`${detail}\n\n${t('Delete this notebook from Gemini Notebook? This cannot be undone.')}`)) return;
        const response = await chrome.runtime.sendMessage({ type: 'DELETE_JOB_NOTEBOOK', runId, snapshot: check.snapshot });
        if (!response?.ok) throw new Error(response?.message || 'Could not confirm notebook deletion.');
        await refreshQueue();
    } catch (error) {
        showError(error.message);
    } finally {
        if (button?.isConnected) button.disabled = false;
    }
}

async function allowFallbackDownload(state) {
    try {
        const pattern = httpOriginPattern(state.originalPdfUrl);
        if (!pattern || !await chrome.permissions.request({ origins: [pattern] })) return;
        await resumeFallbackFromPopup(state.runId);
    } catch (error) { showError(error.message); }
}

function selectFallbackPdf(runId) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.pdf,application/pdf';
    input.addEventListener('change', async () => {
        try {
            const file = input.files?.[0];
            if (!file) return;
            assertPdfUploadSize(file.size);
            if (!hasPdfSignature(await file.slice(0, 1024).arrayBuffer())) throw new Error("This file isn't a valid PDF. Choose another file.");
            await resumeFallbackFromPopup(runId, {
                fileName: file.name, fileDataBase64: await readFileAsBase64(file),
            });
        } catch (error) { showError(error.message); }
    });
    input.click();
}

async function resumeFallbackFromPopup(runId, file = {}) {
    const response = await chrome.runtime.sendMessage({ type: 'RESUME_PDF_FALLBACK', runId, ...file });
    if (!response?.ok) throw new Error(response?.message || 'Could not resume PDF upload.');
    selectedRunId = runId;
    await refreshQueue();
}

// =========================================================================
// Pipeline control
// =========================================================================

async function startPipeline(pdfUrl, pageUrl, sourceType = 'pdf', sourceTitle = null, pdfEvidence = null, paywalled = false) {
    const btn = document.getElementById('btn-start') || document.getElementById('btn-start-url');
    const originalText = btn?.textContent || '';
    if (btn) { btn.disabled = true; btn.textContent = t("⏳ Starting..."); }
    try {
        const pageText = sourceType === 'webpage' ? await capturePageText(pageUrl) : null;
        const response = await enqueueRequest({ type: 'START_PIPELINE', pdfUrl, pageUrl, sourceType, sourceTitle, pdfEvidence, pageText, paywalled });
        if (!response?.ok) {
            const error = new Error(response?.message || 'Could not start pipeline');
            error.code = response?.code;
            throw error;
        }
        await showQueuedResponse(response);
        return response;
    } catch (error) {
        if (btn?.isConnected) {
            btn.disabled = false;
            btn.textContent = originalText;
        }
        throw error;
    }
}

async function capturePageText(pageUrl) {
    const settings = { ...DEFAULTS, ...(await chrome.storage.local.get('userSettings')).userSettings };
    if (!settings.pageTextFallback) return null;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url !== pageUrl) return null;
    try {
        const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractPageText, args: [pageUrl, true] });
        return results?.[0]?.result?.content || null;
    } catch { return null; }
}

async function startPipelineFromCurrentPageUrl() {
    const btn = document.getElementById('btn-start-url');

    try {
        if (!confirm(t('No paper was detected. Create a notebook and start the selected automation anyway?'))) return;
        if (btn) { btn.disabled = true; btn.textContent = t("Starting..."); }
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const currentUrl = tab?.url || '';
        if (!/^https?:\/\//i.test(currentUrl)) {
            throw new Error('Current tab is not an http(s) webpage URL.');
        }
        const sourceTitle = await detectSourceTitleFromTab(tab);
        await startPipeline(currentUrl, currentUrl, 'webpage', sourceTitle);
    } catch (err) {
        console.warn('[Popup] Could not start webpage URL pipeline:', err?.message || err);
        if (btn) { btn.disabled = false; btn.textContent = t('Create notebook from page'); }
        showError(err?.message || 'Could not use current webpage URL as a source.');
    }
}

async function abortPipeline(runId) {
    try {
        const response = await chrome.runtime.sendMessage({ type: 'ABORT_PIPELINE', runId });
        if (!response?.ok) throw new Error(response?.message || 'Could not stop this job.');
        await refreshQueue();
    } catch (error) { showError(error.message); }
}

async function startPipelineFile(file, pageUrl, sourceTitle = null) {
    const btn = document.getElementById('btn-upload-start') || document.getElementById('btn-upload-manual');
    const originalText = btn?.textContent || '';
    if (btn) { btn.disabled = true; btn.textContent = t('Saving PDF. Keep this popup open...'); }
    try {
        assertPdfUploadSize(file.size);
        const signature = await file.slice(0, 1024).arrayBuffer();
        if (!hasPdfSignature(signature)) throw new Error("This file isn't a valid PDF. Choose another file.");
        const selectedTitle = await choosePdfFileTitle({
            file,
            pageTitle: sourceTitle,
        });
        const fileDataBase64 = await readFileAsBase64(file);
        console.log(`[Popup] Notebook title source: ${selectedTitle.source}`);
        const response = await enqueueRequest({
            type: 'START_PIPELINE_FILE',
            fileName: file.name || 'local-upload.pdf',
            mimeType: file.type || 'application/pdf',
            fileDataBase64, pageUrl,
            sourceTitle: selectedTitle.title,
        });
        if (!response?.ok) {
            const error = new Error(response?.message || 'Could not start file pipeline');
            error.code = response?.code;
            throw error;
        }
        await showQueuedResponse(response);
        return true;
    } catch (error) {
        console.warn('[Popup] Could not start local PDF pipeline:', error?.message || error);
        if (btn?.isConnected) {
            btn.disabled = false;
            btn.textContent = originalText;
        }
        showError(error?.message || 'Could not upload the selected PDF.');
        return false;
    }
}

function filenameFromUrl(url) {
    try {
        const u = new URL(url);
        const raw = u.pathname.split('/').pop() || '';
        const decoded = decodeURIComponent(raw);
        if (decoded && /\.pdf$/i.test(decoded)) return decoded;
    } catch (_) { /* ignore */ }
    return 'local-upload.pdf';
}

function extractPdfUrlFromTabUrl(tabUrl) {
    if (!tabUrl || typeof tabUrl !== 'string') return null;
    if (/^(file|https?):\/\//i.test(tabUrl) && /\.pdf(\?|#|$)/i.test(tabUrl)) {
        return tabUrl;
    }

    try {
        const u = new URL(tabUrl);
        if (u.protocol === 'chrome-extension:') {
            const candidates = [
                u.searchParams.get('src'),
                u.searchParams.get('file'),
                u.searchParams.get('url'),
            ].filter(Boolean);
            for (const raw of candidates) {
                const decoded = decodeURIComponent(raw);
                if (/^(file|https?):\/\//i.test(decoded) && /\.pdf(\?|#|$)/i.test(decoded)) {
                    return decoded;
                }
            }
        }
    } catch (_) { /* ignore */ }
    return null;
}

function isAllowedFileSchemeAccess() {
    return new Promise(resolve => {
        if (!chrome?.extension?.isAllowedFileSchemeAccess) {
            resolve(true);
            return;
        }
        chrome.extension.isAllowedFileSchemeAccess(allowed => resolve(!!allowed));
    });
}

function showFileAccessHint() {
    showError(
        'To create notebooks from local files, enable file access.\n\n' +
        '1) Open chrome://extensions\n' +
        '2) Find this extension\n' +
        '3) Enable "Allow access to file URLs"\n' +
        '4) Reload the extension and try again'
    );
}

async function tryDirectTabPdfRead(tab, preferredPdfUrl = null) {
    const sourceUrl = /^https?:\/\//i.test(preferredPdfUrl || '')
        ? preferredPdfUrl
        : extractPdfUrlFromTabUrl(tab?.url || '');
    if (!sourceUrl) {
        return { ok: false, error: 'No readable PDF URL found in the active tab' };
    }

    if (sourceUrl.startsWith('file://')) {
        const allowed = await isAllowedFileSchemeAccess();
        if (!allowed) {
            return { ok: false, error: 'FILE_ACCESS_DISABLED' };
        }
    }

    try {
        const response = await fetch(sourceUrl, { credentials: 'include' });
        if (!response.ok) {
            return { ok: false, error: `HTTP ${response.status}` };
        }
        const bytes = await readResponseWithinLimit(response);
        const mimeType = response.headers.get('content-type') || 'application/pdf';
        if (!hasPdfSignature(bytes)) return { ok: false, error: 'Current tab content is not a valid PDF' };
        const blob = new Blob([bytes], { type: mimeType });
        const fileDataBase64 = await readFileAsBase64(blob);
        return {
            ok: true,
            fileDataBase64,
            fileName: filenameFromUrl(sourceUrl),
            mimeType,
            sourceUrl,
        };
    } catch (e) {
        return { ok: false, code: e?.code, error: e?.message || 'Could not fetch PDF from active tab URL' };
    }
}

async function requestPdfOriginAccess(pageUrl, pdfUrl) {
    if (!needsOptionalPdfAccess(pageUrl, pdfUrl)) return true;
    const originPattern = httpOriginPattern(pdfUrl);
    if (!originPattern) return true;

    const alreadyGranted = await chrome.permissions.contains({ origins: [originPattern] });
    if (alreadyGranted) return true;

    try {
        return await chrome.permissions.request({ origins: [originPattern] });
    } catch (error) {
        console.warn('[Popup] PDF site permission request was dismissed:', error?.message || error);
        return false;
    }
}

async function startPipelineFromCurrentTabPdf(pageUrl, pdfUrl = null, detectedSourceTitle = null) {
    const btn = document.getElementById('btn-upload-start') || document.getElementById('btn-start');
    if (btn) { btn.disabled = true; btn.textContent = t("Reading current PDF..."); }

    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error('No active tab');
        const originAccessGranted = await requestPdfOriginAccess(tab.url || pageUrl, pdfUrl);
        const pageTitle = detectedSourceTitle || await detectSourceTitleFromTab(tab);

        if (!originAccessGranted) {
            if (!/^https?:\/\//i.test(pdfUrl || '')) {
                throw new Error('Site access was not granted. Choose a local PDF instead.');
            }
            console.log('[Popup] Site access denied; trying Gemini Notebook URL import without downloading the PDF');
            await startPipeline(pdfUrl, pageUrl || tab.url || pdfUrl, 'pdf', pageTitle);
            return;
        }

        let payload = await tryDirectTabPdfRead(tab, pdfUrl);

        if (payload?.code === 'PDF_TOO_LARGE') {
            if (/^https?:\/\//i.test(pdfUrl || '')) {
                console.log('[Popup] PDF is too large for the local bridge; using Gemini Notebook URL import');
                await startPipeline(pdfUrl, pageUrl || tab.url || pdfUrl, 'pdf', pageTitle);
                return;
            }
            const error = new Error(payload.error || 'This local PDF exceeds the 40 MiB safe upload limit.');
            error.code = payload.code;
            throw error;
        }
        if (payload?.error === 'FILE_ACCESS_DISABLED') {
            showFileAccessHint();
            if (btn) {
                btn.disabled = false;
                btn.textContent = t('Create notebook');
            }
            return;
        }

        // Fallback path for pages where URL doesn't expose the actual PDF.
        if (!payload?.ok || !payload.fileDataBase64) {
            const injected = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: async (preferredPdfUrl, maxPdfBytes) => {
                    const pickCandidateUrl = () => {
                        const embed = document.querySelector('embed[type="application/pdf"]');
                        if (embed?.src) return embed.src;
                        const iframePdf = document.querySelector('iframe[src*=".pdf"]');
                        if (iframePdf?.src) return iframePdf.src;
                        return window.location.href;
                    };

                    const toBase64 = (blob) => new Promise((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onload = () => {
                            const result = String(reader.result || '');
                            const commaIdx = result.indexOf(',');
                            resolve(commaIdx >= 0 ? result.substring(commaIdx + 1) : result);
                        };
                        reader.onerror = () => reject(reader.error || new Error('Failed to read PDF blob'));
                        reader.readAsDataURL(blob);
                    });

                    const filenameFromUrl = (url) => {
                        try {
                            const u = new URL(url, window.location.href);
                            const raw = u.pathname.split('/').pop() || '';
                            const decoded = decodeURIComponent(raw);
                            if (decoded && /\.pdf$/i.test(decoded)) return decoded;
                        } catch (_) { /* ignore */ }
                        return 'local-upload.pdf';
                    };

                    const sourceUrl = /^https?:\/\//i.test(preferredPdfUrl || '')
                        ? preferredPdfUrl
                        : pickCandidateUrl();
                    try {
                        const response = await fetch(sourceUrl, { credentials: 'include' });
                        if (!response.ok) {
                            return { ok: false, error: `HTTP ${response.status}` };
                        }
                        const contentLengthHeader = response.headers.get('content-length');
                        const contentLength = Number(contentLengthHeader);
                        if (contentLengthHeader !== null && Number.isFinite(contentLength) && contentLength > maxPdfBytes) {
                            try { await response.body?.cancel?.('PDF exceeds the safe local upload limit'); } catch (_) { /* already closed */ }
                            return { ok: false, code: 'PDF_TOO_LARGE', error: 'PDF exceeds the safe local upload limit.' };
                        }
                        if (!response.body?.getReader) {
                            return { ok: false, code: 'PDF_STREAM_UNAVAILABLE', error: 'PDF response cannot be streamed safely.' };
                        }
                        const reader = response.body.getReader();
                        const chunks = [];
                        let total = 0;
                        try {
                            while (true) {
                                const { done, value } = await reader.read();
                                if (done) break;
                                if (!value?.byteLength) continue;
                                total += value.byteLength;
                                if (total > maxPdfBytes) {
                                    try { await reader.cancel('PDF exceeds the safe local upload limit'); } catch (_) { /* already closed */ }
                                    return { ok: false, code: 'PDF_TOO_LARGE', error: 'PDF exceeds the safe local upload limit.' };
                                }
                                chunks.push(value);
                            }
                        } finally {
                            try { reader.releaseLock(); } catch (_) { /* already released */ }
                        }
                        const bytes = new Uint8Array(total);
                        let offset = 0;
                        for (const chunk of chunks) {
                            bytes.set(chunk, offset);
                            offset += chunk.byteLength;
                        }
                        const mimeType = response.headers.get('content-type') || 'application/pdf';
                        const header = bytes.subarray(0, 1024);
                        let hasSignature = false;
                        for (let i = 0; i <= header.length - 5; i += 1) {
                            if (header[i] === 0x25 && header[i + 1] === 0x50 && header[i + 2] === 0x44 &&
                                header[i + 3] === 0x46 && header[i + 4] === 0x2d) {
                                hasSignature = true;
                                break;
                            }
                        }
                        if (!hasSignature) return { ok: false, error: 'Current tab content is not a valid PDF' };
                        const blob = new Blob([bytes], { type: mimeType });
                        const fileDataBase64 = await toBase64(blob);
                        return {
                            ok: true,
                            fileDataBase64,
                            fileName: filenameFromUrl(sourceUrl),
                            mimeType,
                            sourceUrl,
                        };
                    } catch (e) {
                        return { ok: false, error: e?.message || 'Could not read current PDF from tab' };
                    }
                },
                args: [pdfUrl, MAX_PDF_UPLOAD_BYTES],
            });
            payload = injected?.[0]?.result;
        }

        if (!payload?.ok || !payload.fileDataBase64) {
            if (payload?.code === 'PDF_TOO_LARGE' && /^https?:\/\//i.test(pdfUrl || '')) {
                console.log('[Popup] PDF is too large for the local bridge; using Gemini Notebook URL import');
                await startPipeline(pdfUrl, pageUrl || tab.url || pdfUrl, 'pdf', pageTitle);
                return;
            }
            if (payload?.error === 'FILE_ACCESS_DISABLED') {
                showFileAccessHint();
            }
            const error = new Error(payload?.error || 'Could not read current PDF from tab');
            error.code = payload?.code;
            throw error;
        }

        const selectedTitle = choosePdfTitle({
            payload: payload.fileDataBase64,
            pageTitle,
            filename: payload.fileName,
        });
        console.log(`[Popup] Notebook title source: ${selectedTitle.source}`);

        if (btn) { btn.textContent = t('Saving PDF. Keep this popup open...'); }
        const response = await enqueueRequest({
            type: 'START_PIPELINE_FILE',
            fileName: payload.fileName || 'local-upload.pdf',
            mimeType: payload.mimeType || 'application/pdf',
            fileDataBase64: payload.fileDataBase64,
            pageUrl: pageUrl || payload.sourceUrl || null,
            sourceTitle: selectedTitle.title,
        });
        if (!response?.ok) {
            const error = new Error(response?.message || 'Could not start PDF pipeline');
            error.code = response?.code;
            throw error;
        }
        await showQueuedResponse(response);
    } catch (err) {
        console.warn('[Popup] Direct local PDF read failed, falling back to file picker:', err?.message || err);
        if (btn) {
            btn.disabled = false;
            btn.textContent = t('Create notebook');
        }
        if (['PIPELINE_ALREADY_RUNNING', 'PIPELINE_NOT_IDLE', 'PDF_TOO_LARGE'].includes(err?.code) ||
            /retain ownership/i.test(err?.message || '')) {
            showError(err?.message || 'Another pipeline is already active.');
            return;
        }
        promptForPdfUpload(pageUrl);
    }
}

function promptForPdfUpload(pageUrl) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.pdf,application/pdf';
    input.addEventListener('change', async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        await startPipelineFile(file, pageUrl);
    });
    input.click();
}

function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const result = String(reader.result || '');
            const commaIdx = result.indexOf(',');
            resolve(commaIdx >= 0 ? result.substring(commaIdx + 1) : result);
        };
        reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
        reader.readAsDataURL(file);
    });
}

// =========================================================================
// State polling
// =========================================================================

let pollInterval = null;
let pollInFlight = false;
let pollingEnabled = false;
let elapsedTimer = null;

function startPolling() {
    if (pollingEnabled) return;
    pollingEnabled = true;
    elapsedTimer = setInterval(updateElapsedTimes, 1000);
    const tick = async () => {
        if (!pollingEnabled || pollInFlight) return;
        pollInFlight = true;
        try {
            await refreshQueue();
            if (pollingEnabled) {
                pollInterval = setTimeout(tick, 2000);
            }
        } catch (_) {
            if (pollingEnabled) {
                pollInterval = setTimeout(tick, 2000);
            }
        } finally {
            pollInFlight = false;
        }
    };
    pollInterval = setTimeout(tick, 0);
}

function stopPolling() {
    pollingEnabled = false;
    clearInterval(elapsedTimer);
    elapsedTimer = null;
    if (pollInterval) {
        clearTimeout(pollInterval);
    }
    pollInterval = null;
    pollInFlight = false;
}

// =========================================================================
// Utils
// =========================================================================

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

window.addEventListener('unload', stopPolling);

init();
