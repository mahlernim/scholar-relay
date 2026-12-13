import { pdfWaitReason } from './source-import.js';
import { formatReset } from './usage.js';
// Source-English keys keep call sites readable. Catalog generation checks collisions.
export function messageKey(source) {
    let hash = 2166136261;
    for (const char of source) {
        hash ^= char.codePointAt(0);
        hash = Math.imul(hash, 16777619);
    }
    return `ui_${(hash >>> 0).toString(16)}`;
}

export function t(source, substitutions = []) {
    const values = substitutions.map(String);
    const translated = globalThis.chrome?.i18n?.getMessage(messageKey(source), values);
    return translated || source.replace(/\$(\d+)/g, (_, index) => values[Number(index) - 1] ?? '');
}

// Only run before dynamic/user content is inserted. Never translate document titles,
// collection names, URLs, prompts, protocol values or diagnostic strings by guessing.
export function localizeStaticDocument(doc = document) {
    const language = globalThis.chrome?.i18n?.getUILanguage() || 'en';
    doc.documentElement.lang = language;
    // Arabic is the shipped RTL catalog. Other RTL browser locales fall back
    // to English, so the browser's @@bidi_dir alone cannot select our layout.
    doc.documentElement.dir = /^ar(?:[-_]|$)/i.test(language) ? 'rtl' : 'ltr';
    const walker = doc.createTreeWalker(doc.body, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement.closest('script, style')) continue;
        const source = node.textContent.trim();
        if (source) node.textContent = node.textContent.replace(source, () => t(source));
    }
    for (const el of doc.querySelectorAll('[title], [placeholder], [aria-label]')) {
        for (const attr of ['title', 'placeholder', 'aria-label']) {
            if (el.hasAttribute(attr)) el.setAttribute(attr, t(el.getAttribute(attr)));
        }
    }
    // Toggle labels contain only a decorative track in the original markup.
    for (const input of doc.querySelectorAll('input[type="checkbox"]')) {
        if (input.hasAttribute('aria-label')) continue;
        const row = input.closest('.s-section-header, .s-toggle-row');
        const label = row?.querySelector('.s-section-title, .s-toggle-label');
        if (label) input.setAttribute('aria-label', label.textContent.trim());
    }
}

export function artifactLabel(type) {
    return t({
        audio: '🎧 Audio Overview', video: '🎬 Video Overview', report: '📄 Report',
        quiz: '❓ Quiz', flashcards: '🃏 Flashcards', infographic: '🖼 Infographic',
        slide_deck: '📊 Slide Deck', mind_map: '🧠 Mind Map', data_table: '📋 Data Table',
    }[type] || 'Artifact');
}

export function artifactStatusLabel(status) {
    return t({ completed: 'Ready', failed: 'Failed', in_progress: 'Generating',
        pending: 'Waiting', scheduled: 'Scheduled', uncertain: 'Needs checking' }[status] || 'Waiting');
}

export function taskStatusLabel(task) {
    if (task.status === 'failed' && task.code === 'RPC_REJECTED' && task.rpcCode === 3) return t('Request rejected');
    return artifactStatusLabel(task.status);
}

export function progressDetail(state) {
    if (state.step === 'wait_source' && state.uploadUnconfirmed) return t('Checking the PDF upload. It will not be sent again.');
    // Presentation is derived from stable state, so old saved English states work too.
    if (state.step === 'wait_artifacts') {
        const tasks = state.tasks || [];
        const summary = t('$1 of $2 artifacts ready.', [tasks.filter(task => task.status === 'completed').length, tasks.length]);
        const details = tasks.map(task => `${artifactLabel(task.type)} · ${taskStatusLabel(task)}`);
        return [summary, ...details].join('\n');
    }
    return t({
        auth: 'Connecting to Gemini Notebook...',
        create_notebook: 'Creating notebook...',
        add_source: 'Adding source...',
        download_pdf: 'Downloading PDF...',
        upload_pdf: 'Uploading PDF...',
        wait_source: 'Waiting for source processing...',
        generate_artifacts: 'Requesting artifacts...',
        done: 'Workflow complete.',
    }[state.step] || 'Work in progress...');
}

export function generationLimitSummary(tasks = [], resetAt = null) {
    const limited = tasks.filter(task => task.status === 'failed' &&
        (task.code === 'RATE_LIMITED' || /^RATE_LIMITED:/.test(task.error || '')));
    if (!limited.length) return '';
    const summary = t('Generation is limited for $1. Try again later in the existing notebook.',
        [[...new Set(limited.map(task => artifactLabel(task.type)))].join(', ')]);
    return summary + (Number.isFinite(resetAt) && resetAt > Date.now()
        ? ' ' + t('Compute window resets $1.', [formatReset(resetAt, globalThis.chrome?.i18n?.getUILanguage?.())]) : '');
}

export function errorSummary(detail) {
    const text = typeof detail === 'object' ? String(detail?.message || detail?.error || '') : String(detail || '');
    const code = detail?.code || text.match(/^([A-Z_]+):/)?.[1];
    if (code === 'PDF_UPLOAD_REJECTED') return t('Gemini Notebook rejected this PDF. Check the file in the notebook.');
    if (code === 'SESSION_UNAVAILABLE') return t('Gemini Notebook is temporarily unreachable. Try connecting again later.');
    if (code === 'SESSION_UNRECOGNIZED') return t('Could not recognize the Gemini Notebook session. Open Gemini Notebook and check the details.');
    if (code === 'SESSION_ACCESS_REQUIRED') return t('Gemini Notebook opened an access page. Open Notebook in your browser and check access.');
    if (code === 'SESSION_RATE_LIMITED') return t('Gemini Notebook has reached a limit. Wait before starting more work.');
    if (code === 'AUTH_REQUIRED') return t('Sign in to Gemini Notebook, then reopen this popup.');
    const source = /isn't a valid PDF|not a PDF|not a valid PDF|PDF signature/i.test(text)
        ? "This file isn't a valid PDF. Choose another file."
        : /unknown|uncertain|unconfirmed|timed? ?out|timeout|no source ID|did not respond|malformed|interrupted|avoid duplicate/i.test(text)
        ? 'The result could not be confirmed. Check Gemini Notebook before starting again.'
        : /40 MiB|too large|size limit/i.test(text)
        ? 'This PDF exceeds the upload limit. Upload it directly in Gemini Notebook.'
        : /sign.?in|authentication|logged in/i.test(text)
        ? 'Sign in to Gemini Notebook, then reopen this popup.'
        : /quota|rate.?limit/i.test(text)
        ? 'Gemini Notebook has reached a limit. Wait before starting more work.'
        : /at least one artifact/i.test(text)
        ? 'Choose at least one artifact in Settings before starting.'
        : /already (active|running)|Stop the active pipeline|not idle/i.test(text)
        ? 'A workflow is already active. Check its progress before starting another.'
        : /file access|Allow access to file URLs|FILE_ACCESS_DISABLED/i.test(text)
        ? 'Enable Allow access to file URLs in Chrome extension settings, or choose Upload local PDF.'
        : 'This workflow needs attention. Check the details before continuing.';
    return t(source);
}

export function pdfWaitSummary(state) {
    const reason = pdfWaitReason(state);
    if (reason === 'permission') return t('Download permission is needed. Allow access or select a PDF to continue in this notebook.');
    if (reason === 'publisher') return t('The publisher blocked the PDF download. Select a downloaded PDF to continue in this notebook.');
    return t('The PDF could not be downloaded. Select a PDF to continue in this notebook.');
}

export function artifactMetadataText(task) {
    const parts = [];
    if (Number.isFinite(task.durationSeconds) && task.durationSeconds >= 0) {
        const seconds = Math.floor(task.durationSeconds);
        const minutes = Math.floor(seconds / 60);
        parts.push(minutes >= 60
            ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
            : `${minutes}:${String(seconds % 60).padStart(2, '0')}`);
    }
    if (Number.isSafeInteger(task.slideCount) && task.slideCount >= 0) parts.push(t('Slides $1', [task.slideCount]));
    if (Number.isSafeInteger(task.sourceCount) && task.sourceCount >= 0) parts.push(t('Sources $1', [task.sourceCount]));
    return parts.join(' · ');
}
