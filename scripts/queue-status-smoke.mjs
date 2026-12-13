import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { messageKey } from '../i18n.js';

// Controlled queue fixtures verify presentation without making remote requests.
export async function queueStatusSmoke({ popup, evaluate, reload, root }) {
    const assert = (condition, message) => { if (!condition) throw new Error(message); };
    const out = join(root, 'dist', 'queue-status-qa');
    await mkdir(out, { recursive: true });
    const now = Date.now();
    const base = { sourceTitle: 'Queue status check', startedAt: new Date(now - 65000).toISOString(),
        stepStartedAt: new Date(now).toISOString(), settings: { notificationEnabled: false } };
    const active = { type: 'audio', taskId: 'known-audio', status: 'in_progress' };
    const uncertain = { type: 'video', taskId: null, status: 'uncertain' };
    const completed = { type: 'audio', taskId: 'ready-audio', status: 'completed' };
    const failed = { type: 'video', taskId: null, status: 'failed' };
    const scheduled = { type: 'audio', taskId: 'scheduled-audio', status: 'scheduled' };
    const fixtures = [
        { ...base, runId: 'status-mixed', status: 'running', step: 'wait_artifacts', tasks: [active, uncertain] },
        { ...base, runId: 'status-uncertain', status: 'running', step: 'wait_artifacts', tasks: [{ ...uncertain, type: 'audio' }, uncertain] },
        { ...base, runId: 'status-failed', status: 'completed', step: 'done', tasks: [completed, failed], completedAt: new Date(now).toISOString() },
        { ...base, runId: 'status-scheduled', status: 'running', step: 'wait_artifacts', tasks: [scheduled, completed] },
        { ...base, runId: 'status-handoff', status: 'handed_off', step: 'wait_artifacts', tasks: [scheduled, completed],
            scheduledObserved: true, handedOffAt: new Date(now).toISOString(), notebookUrl: 'https://notebook.google.com/notebook/scheduled-smoke' },
    ];
    const unknownHint = 'Some requests may still be running in Gemini Notebook. Check this notebook for the result.';
    const failedHint = 'Some requests failed. Check this notebook for details.';
    const localHint = 'You can close this popup, but keep Chrome open for the remaining work.';
    const handedOffHint = 'Local monitoring ended. Check this notebook for scheduled or running results.';
    const results = [];
    for (const locale of ['en', 'ko', 'ja', 'es', 'fr', 'de', 'pt_BR', 'zh_CN', 'it', 'zh_TW', 'hi', 'ar', 'nl', 'es_419']) {
        const catalog = JSON.parse(await readFile(join(root, '_locales', locale, 'messages.json'), 'utf8'));
        const expected = (source, values = []) => catalog[messageKey(source)].message.replace(/\$(\d+)/g, (_, i) => values[i - 1] ?? '');
        const { identifier } = await popup.call('Page.addScriptToEvaluateOnNewDocument', { source: `
            const catalog=${JSON.stringify(catalog)};
            chrome.i18n.getUILanguage=()=>${JSON.stringify(locale.replace('_', '-'))};
            chrome.i18n.getMessage=(key,values=[])=>catalog[key]?.message.replace(/\\$(\\d+)/g,(_,i)=>values[i-1]??'')||'';
        ` });
        try {
            for (const width of [320, 360]) {
                await popup.call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
                const seeded = await evaluate(popup, `chrome.runtime.sendMessage({type:'SMOKE_SET_QUEUE',queue:${JSON.stringify({ version: 1, paused: true, jobs: fixtures })}})`);
                assert(seeded?.ok, `${locale} status queue fixture was not committed`);
                await reload(popup);
                const view = await evaluate(popup, `(async () => {
                    await globalThis.__smoke.refreshQueue();
                    document.getElementById('finished-jobs').open=true;
                    return { width:document.documentElement.scrollWidth, advice:document.getElementById('queue-guidance').innerText, cards:[...document.querySelectorAll('[data-job]')].map(card=>({
                        id:card.dataset.job, phase:card.querySelector('.job-phase-label').textContent,
                        count:card.querySelector('.job-ready-count')?.textContent,
                        hint:card.querySelector('.job-hint').textContent,
                        active:!!card.querySelector('.job-activity.is-active'),
                        phaseFits:card.querySelector('.job-phase').scrollWidth<=card.querySelector('.job-phase').clientWidth+1,
                        labelFits:card.querySelector('.job-phase-label').scrollWidth<=card.querySelector('.job-phase-label').clientWidth+1,
                        hintFits:card.querySelector('.job-hint').scrollWidth<=card.querySelector('.job-hint').clientWidth+1,
                        metrics:Object.fromEntries([
                            ['phase','.job-phase'],['label','.job-phase-label'],['count','.job-ready-count'],
                            ['timer','.job-elapsed'],['hint','.job-hint']
                        ].map(([name,selector])=>{
                            const element=card.querySelector(selector);
                            return [name,{text:element.textContent,clientWidth:element.clientWidth,
                                scrollWidth:element.scrollWidth,width:element.getBoundingClientRect().width,
                                font:getComputedStyle(element).font}];
                        }))
                    }))};
                })()`);
                assert(view.width <= width, `${locale} ${width}px status queue overflow`);
                assert(view.advice === expected(localHint), `${locale} suggests closing Chrome with unresolved jobs`);
                assert(view.cards.length === fixtures.length, `${locale} status queue lost a job`);
                for (const card of view.cards) {
                    const mixed = card.id === 'status-mixed';
                    const failedOnly = card.id === 'status-failed';
                    const deferred = card.id === 'status-scheduled';
                    const handedOff = card.id === 'status-handoff';
                    assert(card.phase === expected(mixed ? 'Generating' : deferred ? 'Scheduled' : 'Needs checking'), `${locale} ${card.id} phase contradicts the task outcomes`);
                    assert(card.active === mixed, `${locale} ${card.id} activity contradicts the task outcomes`);
                    assert(card.hint === (deferred ? '' : expected(failedOnly ? failedHint : handedOff ? handedOffHint : unknownHint)), `${locale} ${card.id} handoff hint contradicts the task outcomes`);
                    assert(card.count === expected('$1/$2 ready', [failedOnly || deferred || handedOff ? 1 : 0, 2]), `${locale} ${card.id} lost the ready count`);
                    assert(card.phaseFits && card.labelFits && card.hintFits,
                        `${locale} ${width}px ${card.id} status text is clipped ${JSON.stringify(card.metrics)}`);
                }
                const partial = await evaluate(popup, `(() => {
                    document.querySelector('[data-show="status-failed"]').click();
                    return { items:[...document.querySelectorAll('.result-list li b')].map(el=>el.textContent),
                        celebrating:!!document.querySelector('.completed-box .icon'), width:document.documentElement.scrollWidth };
                })()`);
                assert(partial.items.join(',') === [expected('Ready'), expected('Failed')].join(',') &&
                    !partial.celebrating && partial.width <= width, `${locale} partial results hidden or celebrated`);
                results.push({ locale, width, ...view });
                await evaluate(popup, `document.getElementById('job-queue').scrollIntoView({block:'start'})`);
                await popup.call('Page.bringToFront');
                const screenshot = await popup.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
                await writeFile(join(out, `${locale}-${width}.png`), Buffer.from(screenshot.data, 'base64'));
                for (const id of ['status-scheduled', 'status-handoff']) {
                    await evaluate(popup, `document.querySelector('[data-show="${id}"]').click()`);
                    const detail = await evaluate(popup, `({active:!!document.querySelector('#content .step-indicator.active'),
                        success:!!document.querySelector('#content .completed-box'),
                        text:document.getElementById('content').textContent})`);
                    assert(!detail.active && !detail.success, `${locale} ${id} falsely animates or celebrates completion`);
                    assert(detail.text.includes(expected('Scheduled')), `${locale} ${id} loses the scheduled artifact detail`);
                }
            }
            if (locale === 'en') {
                const focusCheck = await evaluate(popup, `(async () => {
                    const set=async jobs=>{await chrome.runtime.sendMessage({type:'SMOKE_SET_QUEUE',queue:{version:1,paused:false,jobs}});await __smoke.refreshQueue()};
                    const audio={runId:'first',sourceTitle:'Audio',status:'running',step:'wait_artifacts',tasks:[{taskId:'one',type:'audio',status:'in_progress'}]};
                    const next={runId:'second',status:'queued',step:'queued',sourceTitle:'Waiting'};
                    await set([audio,next]);
                    const title=document.querySelector('[data-show="first"]'); title.focus(); title.click();
                    const local=document.body.innerText;
                    await set([audio,{...audio,runId:'second'}]);
                    return {local,remote:document.body.innerText,focused:document.activeElement.dataset.show};
                })()`);
                assert(focusCheck.local.includes('keep Chrome open') && !focusCheck.local.includes('close Chrome') &&
                    focusCheck.remote.includes('close Chrome') && !focusCheck.remote.includes('keep Chrome open') &&
                    focusCheck.focused === 'first', 'Mixed queue guidance or focused job did not survive a refresh');
                const priorityJobs = [
                    { ...fixtures[2], runId: 'status-limit', tasks: [completed, { ...failed, code: 'RATE_LIMITED' }], nextEligibleAt: now + 3600000 },
                    { ...fixtures[2], runId: 'status-retry', nextEligibleAt: now + 3600000 },
                    { ...fixtures[2], runId: 'status-ready', tasks: [completed] },
                    { ...fixtures[2], runId: 'status-source', tasks: [] },
                    { ...fixtures[4], runId: 'status-handoff-limit', tasks: [scheduled, { ...failed, code: 'RATE_LIMITED' }] },
                ];
                await evaluate(popup, `chrome.runtime.sendMessage({type:'SMOKE_SET_QUEUE',queue:${JSON.stringify({ version: 1, paused: true, jobs: priorityJobs })}})`);
                await reload(popup);
                const priority = await evaluate(popup, `(async () => {
                    await globalThis.__smoke.refreshQueue();
                    return Object.fromEntries([...document.querySelectorAll('[data-job]')].map(card=>[card.dataset.job,{
                        phase:card.querySelector('.job-phase-label').textContent,hint:card.querySelector('.job-hint').textContent,
                        active:!!card.querySelector('.job-activity.is-active'),count:card.querySelector('.job-ready-count')?.textContent
                    }]));
                })()`);
                assert(priority['status-limit'].hint.startsWith('Generation is limited for '), 'Generation-limit hint lost priority over retry and failure hints');
                assert(priority['status-retry'].hint.startsWith('Server wait until '), 'Server wait lost priority over the failure hint');
                assert(priority['status-ready'].phase === 'Ready' && !priority['status-ready'].active && priority['status-ready'].count === '1/1 ready', 'Complete result lost Ready or still animates');
                assert(priority['status-source'].phase === 'Ready' && !priority['status-source'].count && priority['status-source'].hint === 'Source imported. No artifacts requested.', 'Source-only completion claims artifact generation');
                assert(priority['status-handoff-limit'].hint === handedOffHint && !priority['status-handoff-limit'].active,
                    'A sibling quota failure hides the scheduled handoff or makes it animate');
                await evaluate(popup, `document.querySelector('[data-show="status-handoff-limit"]').click()`);
                const handoffDetail = await evaluate(popup, `document.getElementById('content').textContent`);
                assert(handoffDetail.includes(handedOffHint) && handoffDetail.includes('Generation is limited for '),
                    'The job detail must retain both the ended-monitoring guidance and the sibling quota failure');
            }
        } finally {
            await popup.call('Page.removeScriptToEvaluateOnNewDocument', { identifier });
        }
    }
    await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
    await evaluate(popup, `globalThis.__smoke.setFixtureState({status:'idle'})`);
    await popup.call('Emulation.setDeviceMetricsOverride', { width: 360, height: 600, deviceScaleFactor: 1, mobile: false });
    await reload(popup);
    console.log('Queue status smoke passed in fourteen locales at 320/360 px with consistent phases, hints, activity, ready counts and hint priority.');
}
