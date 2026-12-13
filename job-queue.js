export const MAX_QUEUED_JOBS = 20;
export const MAX_GENERATING_JOBS = 3;
export const MAX_HISTORY_JOBS = 50;
export const MAX_QUEUED_PDF_BYTES = 100 * 1024 * 1024;

export const isUnfinishedJob = job => ['queued', 'running', 'stopping'].includes(job.status);
// Unknown service states remain unresolved. Uncertain submissions need checking
// without being polled as confirmed artifact identities.
export const isUnsettledArtifactTask = task => !['completed', 'failed', 'uncertain'].includes(task.status);
export const isPreparingJob = job => job.status === 'running' &&
    !['wait_artifacts', 'wait_pdf_access', 'wait_source_choice', 'queued_pdf'].includes(job.step);

export function canStartNextJob(queue) {
    return !queue.paused && !queue.serviceBlock && !queue.jobs.some(isPreparingJob) &&
        queue.jobs.filter(job => job.status === 'running' && job.step === 'wait_artifacts').length < MAX_GENERATING_JOBS;
}

export function jobHandoff(job) {
    if (job.status === 'queued' || job.step === 'queued_pdf') return 'saved';
    if (job.status === 'handed_off') return 'handed_off';
    if (job.status === 'error' || job.step === 'wait_pdf_access') return 'attention';
    const tasks = job.tasks || [];
    if (job.status === 'completed' || job.step === 'wait_artifacts' || job.status === 'stopped') {
        if (tasks.some(task => task.status === 'failed') &&
            tasks.every(task => ['completed', 'failed'].includes(task.status))) return 'failed';
        if (job.status === 'completed') return tasks.some(task => task.status !== 'completed') ? 'check' : 'ready';
        if (job.status === 'running' && tasks.length && tasks.every(task => task.status === 'completed')) return 'ready';
    }
    if (job.step === 'wait_artifacts' && job.tasks?.length &&
        job.tasks.every(task => task.taskId && ['in_progress', 'pending', 'scheduled', 'completed'].includes(task.status))) {
        return job.tasks.some(task => task.status === 'scheduled') ? 'scheduled' : 'accepted';
    }
    if (job.step === 'wait_artifacts' || job.status === 'stopped') return 'check';
    return 'preparing';
}

// Chrome can close only after every unfinished paper has a confirmed handoff.
// Do not infer acceptance from an elapsed user timer or an empty task list.
export function queueHandoff(jobs) {
    const active = jobs.filter(isUnfinishedJob);
    if (!active.length) return null;
    const phases = active.map(jobHandoff);
    if (active.some(job => job.status !== 'running' || job.step !== 'wait_artifacts') ||
        phases.some(phase => !['accepted', 'scheduled', 'ready'].includes(phase))) return 'local';
    if (phases.includes('scheduled')) return 'scheduled';
    return phases.includes('accepted') ? 'accepted' : null;
}

export function jobPhase(job) {
    if (job.status === 'queued' || job.step === 'queued_pdf') return 'queued';
    if (job.status === 'handed_off') return 'check';
    if (job.status === 'completed') return jobHandoff(job) === 'ready' ? 'ready' : 'check';
    if (job.status === 'stopped') return 'stopped';
    if (job.step === 'wait_pdf_access' && job.status === 'running') return 'attention';
    if (job.status === 'error') return 'check';
    if (job.step === 'wait_artifacts') {
        if (jobHandoff(job) === 'ready') return 'ready';
        if (hasKnownArtifactActivity(job)) return 'generating';
        return jobHandoff(job) === 'scheduled' ? 'scheduled' : 'check';
    }
    return 'preparing';
}

function hasKnownArtifactActivity(job) {
    return !!job.tasks?.some(task => task.taskId && task.status === 'in_progress');
}

// Presentation helpers read persisted timestamps. They never poll or write state.
export function jobElapsedText(job, now = Date.now()) {
    const waiting = job.status === 'running' && job.step === 'wait_pdf_access';
    const start = Date.parse(waiting ? job.attentionSince : job.status === 'queued' ? job.queuedAt : job.startedAt || job.queuedAt);
    const end = isUnfinishedJob(job) ? now : Date.parse(job.handedOffAt || job.completedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
    const seconds = Math.floor(Math.max(0, end - start) / 1000);
    const pad = value => String(value).padStart(2, '0');
    if (seconds < 3600) return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
    return `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

export function jobReadyCount(job) {
    // During submission, tasks contains only requests attempted so far.
    if (!['wait_artifacts', 'done'].includes(job.failedStep || job.step) || !job.tasks?.length) return null;
    return { ready: job.tasks.filter(task => task.status === 'completed').length, total: job.tasks.length };
}

export function hasJobActivity(job) {
    return job.status === 'running' && !['wait_pdf_access', 'queued_pdf'].includes(job.step) &&
        (job.step !== 'wait_artifacts' || hasKnownArtifactActivity(job));
}

// One serialized writer for the whole queue. A late callback may update only
// its own running job, with the same step checks used by the original pipeline.
export function createJobQueue({ read, write }) {
    let tail = Promise.resolve();
    function transact(operation) {
        const apply = async () => {
            const queue = await read();
            const result = await operation(queue);
            if (!result) return { applied: false };
            const finished = queue.jobs.filter(job => !isUnfinishedJob(job));
            const obsolete = new Set(finished.filter(job => job.status !== 'handed_off' && !['unknown', 'deleting'].includes(job.cleanupStatus)).slice(0, Math.max(0, finished.length - MAX_HISTORY_JOBS)));
            queue.jobs = queue.jobs.filter(job => !obsolete.has(job));
            await write(queue);
            let effectError = null;
            try { await result.afterWrite?.(); } catch (error) { effectError = error; }
            return { applied: true, ...result, effectError };
        };
        tail = tail.then(apply, apply);
        return tail;
    }
    return {
        transact,
        transition(runId, updates, { expectedSteps, condition, afterWrite } = {}) {
            return transact(queue => {
                const job = queue.jobs.find(item => item.runId === runId);
                if (job?.status !== 'running' || (expectedSteps && !expectedSteps.includes(job.step)) ||
                    (condition && !condition(job))) return null;
                Object.assign(job, typeof updates === 'function' ? updates(job) : updates);
                return { state: job, afterWrite };
            });
        },
    };
}
