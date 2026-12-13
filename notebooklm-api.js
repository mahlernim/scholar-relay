import { withRequestDeadline } from './request-deadline.js';
import { retryGate, retryWaitError, parseRetryAfter } from './retry-policy.js';
import { quizTypeExclusions } from './settings.js';
import { meterEnabled, decodeUsage } from './usage.js';
/**
 * NotebookLM API client for Chrome Extension (service worker context).
 * 
 * Port of notebooklm-py RPC protocol to JavaScript.
 * Uses fetch() with credentials from browser cookies.
 */

const DEFAULT_BASE_URL = 'https://notebook.google.com';
const LEGACY_BASE_URL = 'https://notebooklm.google.com';
const PERSONAL_BASE_URLS = [DEFAULT_BASE_URL, LEGACY_BASE_URL];
let _baseUrl = DEFAULT_BASE_URL;

function appUrl(path = '/') {
  return `${_baseUrl}${path}`;
}

function getNotebookUrl(notebookId) {
  return appUrl(`/notebook/${notebookId}`);
}

// RPC Method IDs (reverse-engineered from notebooklm-py rpc/types.py)
const RPCMethod = {
  GET_ACCOUNT: 'SatQRc',
  LIST_QUOTA_SUMMARY: 'EylDcb',
  CREATE_NOTEBOOK: 'CCqFvf',
  GET_NOTEBOOK: 'rLM1Ne',
  DELETE_NOTEBOOK: 'WWINqb',
  ADD_SOURCE: 'izAoDd',
  ADD_SOURCE_FILE: 'o4cbdc',
  CREATE_ARTIFACT: 'R7cb6c',
  LIST_ARTIFACTS: 'gArtLc',
  GENERATE_MIND_MAP: 'yyryJe',
  CREATE_NOTE: 'CYK0Xb',
  UPDATE_NOTE: 'cYAfTb',
  LIST_LABELS: 'I3xc3c',
  UPDATE_LABEL: 'le8sX',
};

// Artifact type codes (from notebooklm-py rpc/types.py ArtifactTypeCode)
const ArtifactTypeCode = {
  AUDIO: 1,
  REPORT: 2,      // Briefing Doc, Study Guide, Blog Post, Custom
  VIDEO: 3,
  QUIZ: 4,        // also used for Flashcards
  MIND_MAP: 5,
  INFOGRAPHIC: 7,
  SLIDE_DECK: 8,
  DATA_TABLE: 9,
};

// Audio format options
const AudioFormat = {
  DEEP_DIVE: 1,
  BRIEF: 2,
  CRITIQUE: 3,
  DEBATE: 4,
};

// Audio length options
const AudioLength = {
  SHORT: 1,
  DEFAULT: 2,
  LONG: 3,
};

// Video format options
const VideoFormat = {
  EXPLAINER: 1,
  BRIEF: 2,
};

// Video visual style options
const VideoStyle = {
  AUTO_SELECT: 1,
  CUSTOM: 0,
  CLASSIC: 2,
  WHITEBOARD: 3,
  KAWAII: 9,
  ANIME: 7,
  WATERCOLOR: 6,
  RETRO_PRINT: 8,
  HERITAGE: 4,
  PAPER_CRAFT: 5,
};

// Quiz/flashcard quantity options
const QuizQuantity = {
  FEWER: 1,
  STANDARD: 2,
  MORE: 3,
};

// Quiz/flashcard difficulty options
const QuizDifficulty = {
  EASY: 1,
  MEDIUM: 2,
  HARD: 3,
};

// Report format strings
const ReportFormat = {
  BRIEFING_DOC: 'briefing_doc',
  STUDY_GUIDE: 'study_guide',
  BLOG_POST: 'blog_post',
  CUSTOM: 'custom',
};

// Slide deck format options
const SlideDeckFormat = {
  DETAILED_DECK: 1,
  PRESENTER_SLIDES: 2,
};

// Slide deck length options
const SlideDeckLength = {
  DEFAULT: 1,
  SHORT: 2,
};

// Infographic orientation options
const InfographicOrientation = {
  LANDSCAPE: 1,
  PORTRAIT: 2,
  SQUARE: 3,
};

// Infographic detail options
const InfographicDetail = {
  CONCISE: 1,
  STANDARD: 2,
  DETAILED: 3,
};

// Infographic visual style options. These values are distinct from VideoStyle.
const InfographicStyle = {
  AUTO_SELECT: 1,
  SKETCH_NOTE: 2,
  PROFESSIONAL: 3,
  BENTO_GRID: 4,
  EDITORIAL: 5,
  INSTRUCTIONAL: 6,
  BRICKS: 7,
  CLAY: 8,
  ANIME: 9,
  KAWAII: 10,
  SCIENTIFIC: 11,
};

// Artifact status codes
const ArtifactStatus = {
  UNKNOWN: 0,
  PENDING: 1,
  PROCESSING: 2,
  COMPLETED: 3,
  FAILED: 4,
  SUGGESTED: 5,
  PENDING_REVIEW: 6,
  SCHEDULED: 7,
};

// Source status codes
const SourceStatus = {
  UNKNOWN: 0,
  PROCESSING: 1,
  READY: 2,
  ERROR: 3,
  PREPARING: 5,
};

// =========================================================================
// Token management
// =========================================================================

let _csrfToken = null;
let _sessionId = null;
let _tokenFetchPromise = null;
let _tokenFetchRecovery = null;
let _retrySleep = sleep;
let _mutationTimeoutMs = 15000;
let _readTimeoutMs = 15000;

const READ_ONLY_RPC_METHODS = new Set([
  RPCMethod.GET_ACCOUNT,
  RPCMethod.LIST_QUOTA_SUMMARY,
  RPCMethod.GET_NOTEBOOK,
  RPCMethod.LIST_ARTIFACTS,
  RPCMethod.LIST_LABELS,
]);

const MAX_READ_ATTEMPTS = 3;

function requestTemplateOptions() {
  return [
    2,
    null,
    null,
    [1, null, null, null, null, null, null, null, null, null, [1]],
  ];
}

function artifactClientOptions() {
  return [
    2,
    null,
    null,
    [1, null, null, null, null, null, null, null, null, null, [1]],
    [[1, 4, 8, 2, 3, 6]],
  ];
}

function collectionRequestOptions() {
  return [
    2,
    null,
    null,
    [1, null, null, null, null, null, null, null, null, null, [1, 3]],
  ];
}

/**
 * Fetch CSRF token (SNlM0e) and session ID (FdrFJe) from NotebookLM homepage.
 * Since we're in a Chrome extension, browser cookies are sent automatically.
 */
// Every forced refresh, including queued setup and RPC recovery, joins this promise.
function fetchTokens({ recoverMissingTokens = false } = {}) {
  if (!_tokenFetchPromise) {
    _tokenFetchRecovery = { enabled: recoverMissingTokens, retried: false };
    _tokenFetchPromise = discoverTokens(_tokenFetchRecovery).finally(() => {
      _tokenFetchPromise = null;
      _tokenFetchRecovery = null;
    });
  } else if (recoverMissingTokens) {
    // A rejected read can join an ordinary refresh already in flight.
    _tokenFetchRecovery.enabled = true;
  }
  return _tokenFetchPromise;
}

async function discoverTokens(recovery) {
  const candidates = [_baseUrl, ...PERSONAL_BASE_URLS.filter(url => url !== _baseUrl)];
  const failures = [];
  // Keep the complete discovery within the previous three-read recovery budget.
  // A fast failed discovery can use the remaining time for one sign-in probe.
  const deadline = performance.now() + _readTimeoutMs * 3;
  let probeUrl = null;

  async function readPage(url, readHtml = true) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error('Session discovery timed out.');
    return withRequestDeadline(async signal => {
      const response = await fetch(url, { credentials: 'include', redirect: 'follow', signal });
      const destination = sessionDestination(response.url || url);
      // Google sign-in and access pages can carry token-shaped fields too.
      const html = readHtml && response.ok && destination.kind === 'app' ? await response.text() : '';
      return { response, destination, html };
    }, Math.min(_readTimeoutMs, remaining));
  }

  for (let index = 0; index < candidates.length; index++) {
    const baseUrl = candidates[index];
    const homepageUrl = `${baseUrl}/`;
    const host = new URL(baseUrl).hostname;
    try {
      const { response, destination, html } = await readPage(homepageUrl);

      if (!response.ok || destination.kind === 'signin') {
        failures.push({ host, kind: destination.kind === 'signin' && [200, 401].includes(response.status) ? 'signin'
          : response.status === 429 ? 'rate_limit' : response.status >= 500 ? 'service' : 'http',
          httpStatus: response.status });
        continue;
      }

      const responseHost = destination.host;
      if (destination.kind !== 'app') {
        failures.push({ host, kind: destination.kind, redirectHost: responseHost });
        continue;
      }

      const csrfMatch = html.match(/"SNlM0e"\s*:\s*"([^"]+)"/);
      const sessionMatch = html.match(/"FdrFJe"\s*:\s*"([^"]+)"/);
      if (!csrfMatch || !sessionMatch) {
        failures.push({ host, kind: 'format' });
        // The extension uses the browser's default account. Do not infer an
        // account selection from redirect queries or introduce an authuser value.
        probeUrl ||= `${destination.origin}/login`;
        // After a read RPC rejects auth, a tokenless app response may have
        // rotated browser-managed cookies. Retry this homepage once per shared
        // refresh, without inspecting cookies or extending RPC replay limits.
        if (recovery.enabled && !recovery.retried) {
          recovery.retried = true;
          candidates.splice(index + 1, 0, baseUrl);
        }
        continue;
      }

      _baseUrl = PERSONAL_BASE_URLS.find(
        url => new URL(url).hostname === responseHost
      ) || baseUrl;
      _csrfToken = csrfMatch[1];
      _sessionId = sessionMatch[1];

      console.log(`[NotebookLM API] Tokens fetched successfully from ${responseHost}`);
      return { csrfToken: _csrfToken, sessionId: _sessionId };
    } catch (error) {
      // Do not persist transport error text, response bodies or redirect queries.
      failures.push({ host, kind: 'network' });
    }
  }

  // Try all normal app routes first so a valid fallback or the existing cookie
  // recovery read wins without an extra request. All concurrent callers share
  // this one probe, including callers that enabled recovery while waiting.
  let confirmedSignIn = false;
  if (probeUrl) {
    const host = new URL(probeUrl).hostname;
    try {
      const { response, destination } = await readPage(probeUrl, false);
      if (!response.ok || destination.kind === 'signin') {
        // Google can serve an HTTP 401 challenge at the final sign-in page.
        // A 401 from an app, unknown host or unknown Accounts path is not proof.
        const kind = destination.kind === 'signin' && [200, 401].includes(response.status) ? 'signin'
          : response.status === 429 ? 'rate_limit' : response.status >= 500 ? 'service' : 'http';
        confirmedSignIn = kind === 'signin';
        failures.push({ host, kind, httpStatus: response.status });
      } else if (destination.kind !== 'app') {
        failures.push({ host, kind: destination.kind, redirectHost: destination.host });
      }
    } catch (_) {
      // A blocked or timed-out optional probe cannot establish sign-out. Even
      // an intermediate Accounts redirect can belong to a signed-in SSO flow.
      // Preserve the original session evidence unless the final response is
      // readable and its destination can be validated above.
    }
  }

  _csrfToken = null;
  _sessionId = null;
  const code = failures.some(item => item.kind === 'rate_limit') ? 'SESSION_RATE_LIMITED'
    : failures.some(item => ['network', 'service'].includes(item.kind)) ? 'SESSION_UNAVAILABLE'
    : failures.some(item => item.kind === 'access') ? 'SESSION_ACCESS_REQUIRED'
    : failures.every(item => item.kind === 'signin' || (confirmedSignIn && item.kind === 'format'))
      ? 'AUTH_REQUIRED' : 'SESSION_UNRECOGNIZED';
  const description = {
    AUTH_REQUIRED: 'Sign in to Gemini Notebook before connecting again.',
    SESSION_RATE_LIMITED: 'Session discovery was rate limited. Wait before connecting again.',
    SESSION_UNAVAILABLE: 'Gemini Notebook could not be reached. Try connecting again later.',
    SESSION_ACCESS_REQUIRED: 'Gemini Notebook opened an access page. Open Notebook in your browser and check access.',
    SESSION_UNRECOGNIZED: 'The Gemini Notebook session page was not recognized. Check the service and extension compatibility.',
  }[code];
  const details = failures.map(item => `${item.host}: ${item.kind}${item.httpStatus ? ` HTTP ${item.httpStatus}` : ''}`);
  const error = new Error(`${code}: ${description} ${details.join('. ')}`);
  Object.assign(error, { code, phase: 'auth_discovery', failures });
  throw error;
}

function sessionDestination(value) {
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return { kind: 'redirect', host };
    if (PERSONAL_BASE_URLS.includes(url.origin)) return { kind: 'app', host, origin: url.origin };
    if (host === 'notebook.google' || host === 'notebooklm.google') return { kind: 'access', host };
    if (host === 'accounts.google.com' &&
        /^\/(?:ServiceLogin|AccountChooser|(?:v\d+\/)?signin)(?:[/?]|$)/i.test(url.pathname)) {
      return { kind: 'signin', host };
    }
    return { kind: 'redirect', host };
  } catch (_) {
    return { kind: 'redirect' };
  }
}

async function ensureTokens() {
  // A warm cache must not let new callers escape an in-flight forced refresh.
  if (_tokenFetchPromise) return _tokenFetchPromise;
  if (_csrfToken && _sessionId) return { csrfToken: _csrfToken, sessionId: _sessionId };
  return fetchTokens();
}

// =========================================================================
// RPC Encoding (matches notebooklm-py encoder.py)
// =========================================================================

function encodeRpcRequest(methodId, params) {
  const paramsJson = JSON.stringify(params);
  const inner = [methodId, paramsJson, null, 'generic'];
  return [[inner]];
}

function buildRequestBody(rpcRequest, csrfToken) {
  const fReq = JSON.stringify(rpcRequest);
  let body = `f.req=${encodeURIComponent(fReq)}`;
  if (csrfToken) {
    body += `&at=${encodeURIComponent(csrfToken)}`;
  }
  body += '&';
  return body;
}

function buildUrlParams(rpcMethodId, sourcePath = '/', sessionId = null) {
  const params = new URLSearchParams({
    rpcids: rpcMethodId,
    'source-path': sourcePath,
    hl: 'en',
    rt: 'c',
  });
  if (sessionId) {
    params.set('f.sid', sessionId);
  }
  return params;
}

// =========================================================================
// RPC Decoding (matches notebooklm-py decoder.py)
// =========================================================================

function stripAntiXssi(responseText) {
  if (responseText.startsWith(")]}'")) {
    const newlineIdx = responseText.indexOf('\n');
    if (newlineIdx !== -1) {
      return responseText.substring(newlineIdx + 1);
    }
  }
  return responseText;
}

function parseChunkedResponse(responseText) {
  if (!responseText || !responseText.trim()) return [];

  const chunks = [];
  const text = responseText.trim();
  let cursor = 0;

  const skipWhitespace = () => {
    while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
  };
  const skipLine = () => {
    const newline = text.indexOf('\n', cursor);
    cursor = newline === -1 ? text.length : newline + 1;
  };
  const jsonEnd = start => {
    const first = text[start];
    if (first !== '[' && first !== '{' && first !== '"') {
      const newline = text.indexOf('\n', start);
      return newline === -1 ? text.length : newline;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const char = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') {
          inString = false;
          if (first === '"') return i + 1;
        }
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '[' || char === '{') depth++;
      else if (char === ']' || char === '}') {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    return text.length;
  };

  while (cursor < text.length) {
    skipWhitespace();
    if (cursor >= text.length) break;

    const lineEnd = text.indexOf('\n', cursor);
    const firstLine = text.slice(cursor, lineEnd === -1 ? text.length : lineEnd).trim();
    if (/^\d+$/.test(firstLine)) {
      skipLine();
      skipWhitespace();
    }
    if (cursor >= text.length) break;

    const end = jsonEnd(cursor);
    const record = text.slice(cursor, end);
    try {
      chunks.push(JSON.parse(record));
      cursor = end;
    } catch (e) {
      console.warn('[RPC] Skipping malformed response record');
      skipLine();
    }
  }
  return chunks;
}

function extractRpcResult(chunks, rpcId) {
  let rejectedCreate = false;
  for (const chunk of chunks) {
    if (!Array.isArray(chunk)) continue;

    const items = (chunk.length > 0 && Array.isArray(chunk[0])) ? chunk : [chunk];

    for (const item of items) {
      if (!Array.isArray(item) || item.length < 3) continue;

      // Check for error
      if (item[0] === 'er' && item[1] === rpcId) {
        const errorCode = item.length > 2 ? item[2] : null;
        const error = new Error(`RPC error for ${rpcId}: code=${errorCode}`);
        error.code = 'RPC_REJECTED';
        error.rpcCode = errorCode;
        throw error;
      }

      // Check for success
      if (item[0] === 'wrb.fr' && item[1] === rpcId) {
        let resultData = item[2];

        // Check for rate limit (UserDisplayableError in item[5])
        if (resultData === null && item.length > 5 && item[5] !== null) {
          const serialized = JSON.stringify(item[5]);
          if (serialized.includes('UserDisplayableError')) {
            const error = new Error('RATE_LIMITED: API rate limit or quota exceeded.');
            error.code = 'RATE_LIMITED';
            throw error;
          }
        }

        // Only a matching, empty CREATE_ARTIFACT frame with INVALID_ARGUMENT
        // establishes refusal. Give any returned task ID precedence over it.
        if (rpcId === RPCMethod.CREATE_ARTIFACT && resultData === null &&
            Array.isArray(item[5]) && item[5][0] === 3) {
          rejectedCreate = true;
          continue;
        }
        if (typeof resultData === 'string') {
          return JSON.parse(resultData);
        }
        return resultData;
      }
    }
  }
  if (rejectedCreate) {
    throw Object.assign(new Error('RPC_REJECTED: Gemini Notebook rejected this artifact request.'),
      { code: 'RPC_REJECTED', rpcCode: 3 });
  }
  throw new Error(`No result found for RPC ID: ${rpcId}`);
}

// A null result can carry a google.rpc.Status at index 5. Only canonical
// non-OK codes (1-16) count, matching notebooklm-py _extract_status_code.
const GRPC_UNAUTHENTICATED = 16;

function findNullResultStatus(chunks, rpcId) {
  for (const chunk of chunks) {
    if (!Array.isArray(chunk)) continue;
    const items = (chunk.length > 0 && Array.isArray(chunk[0])) ? chunk : [chunk];
    for (const item of items) {
      if (!Array.isArray(item) || item.length < 6) continue;
      if (item[0] !== 'wrb.fr' || item[1] !== rpcId || item[2] !== null) continue;
      const code = Array.isArray(item[5]) ? item[5][0] : null;
      if (Number.isInteger(code) && code >= 1 && code <= 16) return code;
    }
  }
  return null;
}

function decodeResponse(rawResponse, rpcId, allowNull = false, raiseOnNullStatus = false) {
  const cleaned = stripAntiXssi(rawResponse);
  const chunks = parseChunkedResponse(cleaned);
  const result = extractRpcResult(chunks, rpcId);

  // Opt-in per call site, because some RPCs attach a status to successful nulls.
  const status = result === null && raiseOnNullStatus ? findNullResultStatus(chunks, rpcId) : null;
  if (status !== null) {
    const error = new Error(`RPC_NULL_STATUS: ${rpcId} returned no result with status code ${status}.`);
    error.code = 'RPC_NULL_STATUS';
    error.rpcCode = status;
    throw error;
  }

  if (result === null && !allowNull) {
    throw new Error(`No result found for RPC ID: ${rpcId}`);
  }
  return result;
}

function extractFirstIdFromResult(result) {
  const MAX_DEPTH = 8;
  const visited = new Set();

  function walk(node, depth = 0) {
    if (node === null || node === undefined) return null;
    if (depth >= MAX_DEPTH) return null;

    if (visited.has(node)) return null;
    if (typeof node === 'object' && typeof node !== 'string') {
      visited.add(node);
    }

    if (typeof node === 'string') {
      const value = node.trim();
      if (!value) return null;

      const notebookMatch = value.match(/notebook\/([A-Za-z0-9_-]{10,})/i);
      if (notebookMatch) return notebookMatch[1];

      const sourceMatch = value.match(/source\/([A-Za-z0-9_-]{10,})/i);
      if (sourceMatch) return sourceMatch[1];

      if (isLikelyOpaqueId(value)) return value;

      if (value.startsWith('{') || value.startsWith('[')) {
        try {
          const parsed = JSON.parse(value);
          const parsedId = walk(parsed, depth + 1);
          if (parsedId) return parsedId;
        } catch {
          return null;
        }
      }

      return null;
    }

    if (typeof node === 'number') {
      const value = String(node);
      return null;
    }

    if (Array.isArray(node)) {
      for (const entry of node) {
        const found = walk(entry, depth + 1);
        if (found) return found;
      }
      return null;
    }

    if (typeof node === 'object') {
      const keys = ['id', 'notebookId', 'notebook_id', 'uuid', 'value', 'uid'];
      for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(node, key)) {
          const found = walk(node[key], depth + 1);
          if (found) return found;
        }
      }

      for (const value of Object.values(node)) {
        const found = walk(value, depth + 1);
        if (found) return found;
      }
    }

    return null;
  }

  return walk(result, 0);
}

function isLikelyOpaqueId(value) {
  if (!/^[A-Za-z0-9_-]{10,}$/.test(value) || /^\d+$/.test(value)) return false;
  if (/^[a-z]+(?:_[a-z]+)*$/.test(value) || /^[A-Z]+(?:_[A-Z]+)*$/.test(value)) return false;
  if (/^[A-Z][a-z]+$/.test(value)) return false;
  return true;
}

// =========================================================================
// Core RPC call
// =========================================================================

function retryDelayMs(response, failedAttempt) {
  const wait = parseRetryAfter(response?.headers?.get?.('retry-after'));
  if (wait) return Math.max(0, wait.nextEligibleAt - Date.now());
  return Math.min(1000 * (2 ** failedAttempt), 10000);
}

function mutationUncertainError(methodId, detail) {
  const error = new Error(
    `TRANSIENT_MUTATION_UNCERTAIN: ${detail} The ${methodId} request was not retried to avoid creating duplicate data.`
  );
  error.code = 'TRANSIENT_MUTATION_UNCERTAIN';
  return error;
}

async function rpcCall(methodId, params, sourcePath = '/', allowNull = false, { raiseOnNullStatus = false, ...readOptions } = {}) {
  const isReadOnly = READ_ONLY_RPC_METHODS.has(methodId);
  const maxAttempts = isReadOnly ? MAX_READ_ATTEMPTS : 1;
  let transientAttempt = 0;
  let authRetried = false;

  async function refreshAfterAuthFailure(csrfToken, sessionId) {
    if (authRetried) {
      throw new Error('AUTH_REQUIRED: Gemini Notebook authentication failed after refreshing the session. Sign in again and retry.');
    }
    authRetried = true;
    // A late rejection of old credentials must not invalidate a newer refresh.
    if (_csrfToken === csrfToken && _sessionId === sessionId) {
      _csrfToken = null;
      _sessionId = null;
      await fetchTokens({ recoverMissingTokens: isReadOnly });
    } else {
      if (_tokenFetchPromise || !_csrfToken || !_sessionId) await fetchTokens({ recoverMissingTokens: isReadOnly });
      else await ensureTokens();
    }
  }

  while (transientAttempt < maxAttempts) {
    const { csrfToken, sessionId } = await ensureTokens();
    // This extension has no account selector. Conservatively share the default
    // browser-account transport wait across token refreshes and service aliases.
    // A session token rotates on page loads and cannot identify a durable scope.
    const scope = 'notebook-default-browser-account';
    if (isReadOnly) {
      const wait = await retryGate.check(scope, { ...readOptions, consume: true });
      if (wait) throw retryWaitError(wait, readOptions.mode);
    }
    const rpcRequest = encodeRpcRequest(methodId, params);
    const body = buildRequestBody(rpcRequest, csrfToken);
    const urlParams = buildUrlParams(methodId, sourcePath, sessionId);
    const url = `${appUrl('/_/LabsTailwindUi/data/batchexecute')}?${urlParams.toString()}`;

    let response;
    let responseText;
    const abortController = !isReadOnly && typeof AbortController !== 'undefined'
      ? new AbortController()
      : null;
    let timeoutId = abortController
      ? setTimeout(() => abortController.abort(), _mutationTimeoutMs)
      : null;
    try {
      const fetchRpc = signal => fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body,
        ...(signal ? { signal } : {}),
      });

      if (isReadOnly) {
        const read = await withRequestDeadline(async signal => {
          const response = await fetchRpc(signal);
          return { response, text: response.ok ? await response.text() : '' };
        }, Math.min(_readTimeoutMs, Math.max(1, (readOptions.deadline ?? Infinity) - Date.now())));
        response = read.response;
        responseText = read.text;
      } else {
        response = await fetchRpc(abortController?.signal);
      }

      // Receiving headers confirms that NotebookLM accepted the request. Stop
      // the transport abort timer so a slow streamed body cannot cancel a
      // mutation that the server is still committing.
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }

      if (response.ok && !isReadOnly) {
        {
          let bodyTimeoutId;
          try {
            responseText = await Promise.race([
              response.text(),
              new Promise((resolve, reject) => {
                bodyTimeoutId = setTimeout(() => {
                  const timeoutError = new Error('Mutation response body timed out');
                  timeoutError.name = 'MutationResponseTimeout';
                  reject(timeoutError);
                }, _mutationTimeoutMs);
              }),
            ]);
          } finally {
            if (bodyTimeoutId !== undefined) clearTimeout(bodyTimeoutId);
          }
        }
      }
    } catch (error) {
      if (!isReadOnly) {
        const detail = error?.name === 'AbortError' || error?.name === 'MutationResponseTimeout'
          ? `No complete response was received within ${Math.round(_mutationTimeoutMs / 1000)} seconds.`
          : `Network failure: ${error?.message || 'request failed'}.`;
        throw mutationUncertainError(methodId, detail);
      }
      transientAttempt++;
      if (readOptions.mode === 'optional') throw new Error('Usage read unavailable');
      if (transientAttempt >= maxAttempts) {
        throw new Error(`NETWORK_ERROR: ${methodId} failed after ${maxAttempts} attempts: ${error?.message || 'request failed'}`);
      }
      await _retrySleep(retryDelayMs(null, transientAttempt - 1));
      continue;
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }

    if (response.status === 401 || response.status === 403) {
      if (!isReadOnly) {
        const error = Object.assign(mutationUncertainError(methodId,
          `Gemini Notebook returned HTTP ${response.status} after the request was sent.`), { httpStatus: response.status });
        // Refresh only for later calls. Neither refresh success nor failure
        // establishes whether the sent mutation committed.
        try { await refreshAfterAuthFailure(csrfToken, sessionId); }
        catch (_) { /* Keep the original mutation outcome uncertain. */ }
        throw error;
      }
      await refreshAfterAuthFailure(csrfToken, sessionId);
      continue;
    }

    if (response.status === 429 || response.status >= 500) {
      const serverWait = await retryGate.remember(scope, response.headers?.get?.('retry-after'));
      if (!isReadOnly) {
        throw Object.assign(mutationUncertainError(methodId, `Gemini Notebook returned HTTP ${response.status}.`), serverWait || {});
      }
      transientAttempt++;
      if (serverWait?.nextEligibleAt > Date.now()) {
        const wait = await retryGate.check(scope, readOptions);
        throw retryWaitError(wait || { ...serverWait, canRetry: false }, readOptions.mode);
      }
      if (readOptions.mode === 'optional') throw new Error('Usage read unavailable');
      if (transientAttempt >= maxAttempts) {
        throw new Error(`HTTP ${response.status}: ${methodId} failed after ${maxAttempts} attempts.`);
      }
      await _retrySleep(retryDelayMs(response, transientAttempt - 1));
      continue;
    }

    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}: ${response.statusText}`);
      error.httpStatus = response.status;
      throw error;
    }

    try {
      const result = decodeResponse(responseText, methodId, allowNull, raiseOnNullStatus);
      if (isReadOnly) await retryGate.finish(readOptions.operationId);
      return result;
    } catch (error) {
      if (isReadOnly && error?.code === 'RPC_NULL_STATUS' && error.rpcCode === GRPC_UNAUTHENTICATED) {
        await refreshAfterAuthFailure(csrfToken, sessionId);
        continue;
      }
      if (!isReadOnly && !['RPC_REJECTED', 'RPC_NULL_STATUS', 'RATE_LIMITED'].includes(error?.code)) {
        throw mutationUncertainError(methodId, 'The mutation response could not be decoded.');
      }
      throw error;
    }
  }

  throw new Error(`RPC ${methodId} exhausted its retry budget.`);
}

// =========================================================================
// High-level API methods
// =========================================================================

/**
 * Create a new notebook with optional title.
 * Returns { id, title }
 */
async function createNotebook(title = '') {
  const params = [title, null, null, requestTemplateOptions()];
  const result = await rpcCall(RPCMethod.CREATE_NOTEBOOK, params);

  // Web Project rows store the title at 0 and ID at 2. Never scan titles,
  // source IDs or chat session IDs for an ID-looking string.
  const row = Array.isArray(result) && result.length === 1 && Array.isArray(result[0])
    ? result[0] : result;
  const notebookId = Array.isArray(row) ? row[2] : null;
  if (typeof notebookId !== 'string' || !/^[A-Za-z0-9_-]{10,}$/.test(notebookId)) {
    throw mutationUncertainError(RPCMethod.CREATE_NOTEBOOK, 'The response did not identify the created notebook.');
  }

  console.log(`[NotebookLM API] Created notebook: ${notebookId}`);
  return { id: notebookId, title };
}

/**
 * Delete a notebook.
 * Returns { ok: true }
 */
async function deleteNotebook(notebookId) {
  const params = [[notebookId], [2]];
  try {
    await rpcCall(RPCMethod.DELETE_NOTEBOOK, params, '/', true, { raiseOnNullStatus: true });
  } catch (error) {
    // A confirmed absent target already satisfies deletion. Other explicit
    // rejections and uncertain outcomes must preserve the notebook link.
    if (!['RPC_NULL_STATUS', 'RPC_REJECTED'].includes(error?.code) || error.rpcCode !== 5) throw error;
  }
  console.log(`[NotebookLM API] Deleted notebook: ${notebookId}`);
  return { ok: true };
}

/**
 * List account-level NotebookLM collections.
 * Collections reuse the label RPCs with a null notebook parent and type 3.
 * Returns [{ id, name, emoji, notebookIds }].
 */
async function listCollections() {
  const params = [collectionRequestOptions(), null, 3];
  const result = await rpcCall(RPCMethod.LIST_LABELS, params, '/', true);
  if (!result) return [];
  if (!Array.isArray(result)) {
    throw new Error('COLLECTION_SCHEMA_CHANGED: Collection response was not a list.');
  }

  const rows = result.length > 1 ? result[1] : null;
  if (rows === null || rows === undefined) return [];
  if (!Array.isArray(rows)) {
    throw new Error('COLLECTION_SCHEMA_CHANGED: Collection rows were malformed.');
  }

  return rows.map((row, index) => {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || typeof row[2] !== 'string') {
      throw new Error(`COLLECTION_SCHEMA_CHANGED: Collection row ${index + 1} was malformed.`);
    }
    const rawNotebookIds = row[1] ?? [];
    if (!Array.isArray(rawNotebookIds) || rawNotebookIds.some(id => typeof id !== 'string')) {
      throw new Error(`COLLECTION_SCHEMA_CHANGED: Collection membership row ${index + 1} was malformed.`);
    }
    if (row[3] !== null && row[3] !== undefined && typeof row[3] !== 'string') {
      throw new Error(`COLLECTION_SCHEMA_CHANGED: Collection emoji row ${index + 1} was malformed.`);
    }
    return {
      id: row[2],
      name: row[0],
      emoji: row[3] || null,
      notebookIds: [...rawNotebookIds],
    };
  });
}

/**
 * Add one notebook to an existing collection without retrying the mutation.
 * A read-before-write avoids duplicate membership, and a read-after-write
 * reconciles an uncertain response or a silent server-side no-op.
 */
async function addNotebookToCollection(collectionId, notebookId) {
  if (!collectionId || !notebookId) {
    throw new Error('A collection ID and notebook ID are required.');
  }

  const before = await listCollections();
  const target = before.find(collection => collection.id === collectionId);
  if (!target) {
    throw new Error('The selected collection no longer exists. Refresh the collection list and choose again.');
  }
  if (target.notebookIds.includes(notebookId)) {
    return { ...target, alreadyMember: true };
  }

  const params = [
    collectionRequestOptions(),
    null,
    collectionId,
    [[null, null, null, [[notebookId]]], []],
    3,
  ];

  try {
    await rpcCall(RPCMethod.UPDATE_LABEL, params, '/', true);
  } catch (error) {
    if (error?.code !== 'TRANSIENT_MUTATION_UNCERTAIN') throw error;
    let reconciled;
    try {
      reconciled = (await listCollections()).find(collection => collection.id === collectionId);
    } catch (_) { /* A failed read cannot resolve the sent mutation. */ }
    if (reconciled?.notebookIds.includes(notebookId)) {
      console.warn('[NotebookLM API] Collection mutation response was incomplete; recovered the committed membership.');
      return { ...reconciled, recovered: true };
    }
    throw error;
  }

  const confirmed = (await listCollections()).find(collection => collection.id === collectionId);
  if (!confirmed) {
    throw new Error('The selected collection disappeared while assigning the notebook.');
  }
  if (!confirmed.notebookIds.includes(notebookId)) {
    throw new Error('Gemini Notebook did not confirm that the notebook was added to the selected collection.');
  }
  console.log(`[NotebookLM API] Added notebook ${notebookId} to collection ${collectionId}`);
  return confirmed;
}


function normalizeBinaryPayload(fileData) {
  if (typeof fileData === 'string') {
    const binary = atob(fileData);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  if (fileData instanceof ArrayBuffer) {
    return new Uint8Array(fileData);
  }

  if (ArrayBuffer.isView(fileData)) {
    return new Uint8Array(fileData.buffer, fileData.byteOffset, fileData.byteLength);
  }

  if (Array.isArray(fileData)) {
    return new Uint8Array(fileData);
  }

  throw new Error('Unsupported file payload type');
}

async function registerFileSource(notebookId, filename) {
  const params = [
    [[filename]],
    notebookId,
    requestTemplateOptions(),
  ];

  const result = await rpcCall(
    RPCMethod.ADD_SOURCE_FILE,
    params,
    `/notebook/${notebookId}`,
    true
  );

  const sourceId = extractFirstIdFromResult(result);
  if (!sourceId) {
    throw mutationUncertainError(RPCMethod.ADD_SOURCE_FILE, 'File registration returned no source ID.');
  }
  return String(sourceId);
}

async function startResumableUpload(notebookId, filename, fileSize, sourceId, mimeType) {
  const response = await withRequestDeadline(signal => fetch(`${appUrl('/upload/_/')}?authuser=0`, {
    signal,
    method: 'POST',
    credentials: 'include',
    headers: {
      'Accept': '*/*',
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'x-goog-authuser': '0',
      'x-goog-upload-command': 'start',
      'x-goog-upload-header-content-length': String(fileSize),
      'x-goog-upload-header-content-type': mimeType || 'application/pdf',
      'x-goog-upload-protocol': 'resumable',
    },
    body: JSON.stringify({
      PROJECT_ID: notebookId,
      SOURCE_NAME: filename,
      SOURCE_ID: sourceId,
    }),
  }), 25000);

  if (!response.ok) {
    throw new Error(`Failed to start file upload: HTTP ${response.status} ${response.statusText}`);
  }

  const uploadUrl = response.headers.get('x-goog-upload-url');
  if (!uploadUrl) {
    throw new Error('Failed to start file upload: upload URL missing in response');
  }

  return uploadUrl;
}

async function uploadFileBytes(uploadUrl, binaryPayload, mimeType = 'application/pdf') {
  return withRequestDeadline(async signal => {
    const response = await fetch(uploadUrl, {
      signal, method: 'POST', credentials: 'include',
      headers: {
        'Accept': '*/*',
        'Content-Type': mimeType || 'application/pdf',
        'x-goog-authuser': '0',
        'x-goog-upload-command': 'upload, finalize',
        'x-goog-upload-offset': '0',
      },
      body: binaryPayload,
    });
    if (!response.ok) throw new Error('Upload transport failure');
    // A closed resumable session may still carry an application error.
    // Never include this response body, upload URL or server message in logs.
    if ((await response.text()).trimStart().startsWith('APPLICATION_ERROR;')) {
      throw Object.assign(new Error('PDF_UPLOAD_REJECTED: Gemini Notebook rejected the PDF upload.'),
        { code: 'PDF_UPLOAD_REJECTED' });
    }
    if (response.headers.get('x-goog-upload-status') !== 'final') {
      throw new Error('Upload not confirmed');
    }
  }, uploadDeadlineMs(binaryPayload.byteLength));
}

function uploadDeadlineMs(byteLength) {
  const bytes = Number.isFinite(byteLength) && byteLength > 0 ? byteLength : 0;
  const transferSeconds = Math.ceil(bytes / (256 * 1024));
  return Math.min(300000, 25000 + transferSeconds * 1000);
}

/**
 * Add a local file source to a notebook via resumable upload.
 * Returns { id, title }
 */
async function addFileSource(notebookId, filename, fileData, mimeType = 'application/pdf', onStage = null) {
  if (!filename) {
    throw new Error('Filename is required for file upload');
  }

  const binaryPayload = normalizeBinaryPayload(fileData);
  if (!binaryPayload.byteLength) {
    throw new Error('File payload is empty');
  }

  const sourceId = await registerFileSource(notebookId, filename);
  let uploadStage = 'start';
  try {
    await onStage?.(sourceId, uploadStage);
    const uploadUrl = await startResumableUpload(notebookId, filename, binaryPayload.byteLength, sourceId, mimeType);
    uploadStage = 'finalize';
    await onStage?.(sourceId, uploadStage);
    await uploadFileBytes(uploadUrl, binaryPayload, mimeType);
  } catch (error) {
    if (error?.code === 'PIPELINE_STALE_RUN') throw error;
    const safe = error?.code === 'PDF_UPLOAD_REJECTED' ? error :
      mutationUncertainError(RPCMethod.ADD_SOURCE_FILE, 'The registered file upload could not be confirmed.');
    throw Object.assign(safe, { sourceId, uploadStage });
  }

  console.log(`[NotebookLM API] Uploaded file source: ${sourceId} (${filename})`);
  return { id: sourceId, title: filename };
}

/**
 * Add a URL source to a notebook.
 * Returns { id, title }
 */
async function addUrlSource(notebookId, url, readOptions = {}) {
  // Capture the existing source IDs before creating anything. URL values are
  // not unique within a notebook, so an uncertainty probe must never adopt an
  // older source that happens to use the same URL.
  const baselineSourceIds = new Set(
    (await listSources(notebookId, readOptions)).map(source => String(source.id))
  );
  await readOptions.beforeMutation?.();
  const params = [
    [[null, null, [url], null, null, null, null, null, null, null, 1]],
    notebookId,
    requestTemplateOptions(),
  ];

  let result;
  try {
    result = await rpcCall(
      RPCMethod.ADD_SOURCE, params,
      `/notebook/${notebookId}`
    );
    const id = extractFirstIdFromResult(result);
    if (!id) throw mutationUncertainError(RPCMethod.ADD_SOURCE, 'The response did not identify a source.');
    return { id, title: null };
  } catch (caught) {
    let error = caught;
    if (error?.code === 'RPC_REJECTED' && error.rpcCode === 9) {
      // Only a single new matching ERROR row with the observed connection
      // diagnostic enables recovery. Existing, ambiguous or unknown rows do not.
      try {
        const candidates = (await listSources(notebookId, { mode: 'optional' })).filter(source =>
          !baselineSourceIds.has(source.id) && source.url === url);
        if (candidates.length === 1 && candidates[0].status === SourceStatus.ERROR && candidates[0].experimentalFailureCode === 1)
          error.pageTextFailure = { sourceId: candidates[0].id, url, rpcCode: 9, diagnostic: 1 };
      } catch (_) { /* Preserve the original confirmed rejection. */ }
      throw error;
    }
    if ([400, 422].includes(error?.httpStatus) || (error?.code === 'RPC_REJECTED' && error.rpcCode === 3)) {
      error.code = 'SOURCE_IMPORT_REJECTED';
      throw error;
    }
    if (/No result found for RPC ID|Unexpected token/.test(error?.message || '')) {
      error = mutationUncertainError(RPCMethod.ADD_SOURCE, 'The source response could not be decoded.');
    }
    if (error?.code !== 'TRANSIENT_MUTATION_UNCERTAIN') throw error;

    // The server can commit an ADD_SOURCE mutation while its streaming response
    // remains open. Reconcile through a safe read instead of resending the
    // mutation, which would risk creating a duplicate source.
    try {
      for (let probeAttempt = 0; probeAttempt < 3; probeAttempt++) {
        const sources = await listSources(notebookId);
        const committedMatches = sources.filter(source =>
          !baselineSourceIds.has(String(source.id))
          && (source.url === url || source.title === url)
        );
        if (committedMatches.length === 1) {
          console.warn('[NotebookLM API] Source mutation response was incomplete; recovered the committed source.');
          return committedMatches[0];
        }
        if (committedMatches.length > 1) {
          const ambiguous = new Error(
            'SOURCE_RECOVERY_AMBIGUOUS: More than one new matching source appeared. Check the notebook before retrying.'
          );
          ambiguous.code = 'SOURCE_RECOVERY_AMBIGUOUS';
          throw ambiguous;
        }
        if (probeAttempt < 2) await _retrySleep(2000);
      }
    } catch (probeError) {
      if (probeError?.code === 'SOURCE_RECOVERY_AMBIGUOUS') throw probeError;
      console.warn('[NotebookLM API] Could not reconcile the uncertain source mutation:', probeError.message);
    }

    throw error;
  }


}

/**
 * List all sources in a notebook and return their IDs + statuses.
 */
async function listSources(notebookId, readOptions = {}) {
  const params = [notebookId, null, requestTemplateOptions(), null, 0];
  const result = await rpcCall(
    RPCMethod.GET_NOTEBOOK, params,
    `/notebook/${notebookId}`, false, readOptions
  );

  const sources = [];
  if (Array.isArray(result) && result.length > 0) {
    const nbInfo = result[0];
    if (Array.isArray(nbInfo) && nbInfo.length > 1 && Array.isArray(nbInfo[1])) {
      for (const src of nbInfo[1]) {
        if (!Array.isArray(src) || src.length === 0) continue;
        const rawSrcId = Array.isArray(src[0]) ? src[0][0] : src[0];
        const srcId = extractFirstIdFromResult(rawSrcId) || extractFirstIdFromResult(src) || rawSrcId;
        const title = src.length > 1 ? src[1] : null;
        const metadata = Array.isArray(src[2]) ? src[2] : null;
        const urlCandidates = metadata ? [metadata[7], metadata[5], metadata[0]] : [];
        let sourceUrl = null;
        for (const candidate of urlCandidates) {
          const value = Array.isArray(candidate) ? candidate.find(item => typeof item === 'string') : candidate;
          if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
            sourceUrl = value;
            break;
          }
        }

        // Extract status from src[3][1]
        let status = SourceStatus.UNKNOWN;
        if (Array.isArray(src[3]) && Object.values(SourceStatus).includes(src[3][1])) {
          status = src[3][1];
        }

        const settings = Array.isArray(src[3]?.[2]) ? src[3][2] : null;
        const diagnostic = status === SourceStatus.ERROR && Array.isArray(settings?.[6]) ? settings[6][0] : null;
        sources.push({ id: String(srcId), title, url: sourceUrl, status,
          ...(Number.isInteger(diagnostic) && diagnostic > 0 ? { experimentalFailureCode: diagnostic } : {}) });
      }
    }
  }
  return sources;
}

async function createNote(notebookId, title = 'New Note', content = '') {
  const createParams = [notebookId, '', [1], null, 'New Note'];
  const createResult = await rpcCall(
    RPCMethod.CREATE_NOTE,
    createParams,
    `/notebook/${notebookId}`
  );

  let noteId = null;
  if (Array.isArray(createResult) && createResult.length > 0) {
    if (Array.isArray(createResult[0]) && createResult[0].length > 0) {
      noteId = createResult[0][0];
    } else if (typeof createResult[0] === 'string') {
      noteId = createResult[0];
    }
  }
  if (!noteId) {
    noteId = extractFirstIdFromResult(createResult);
  }
  if (!noteId) {
    throw mutationUncertainError(RPCMethod.CREATE_NOTE, 'Mind map note creation returned no note ID.');
  }

  const updateParams = [
    notebookId,
    String(noteId),
    [[[String(content || ''), String(title || ''), [], 0]]],
  ];
  try {
    await rpcCall(
      RPCMethod.UPDATE_NOTE,
      updateParams,
      `/notebook/${notebookId}`,
      true,
      { raiseOnNullStatus: true }
    );
  } catch (error) {
    // Creation succeeded even when the subsequent content save did not.
    throw Object.assign(error, { notebookId, noteId: String(noteId) });
  }

  return { id: String(noteId), title: String(title || '') };
}


/**
 * Get all source IDs from a notebook.
 */
async function getSourceIds(notebookId) {
  const sources = await listSources(notebookId);
  return sources.map(s => s.id);
}

/**
 * Generate an audio overview.
 * @param {string} notebookId
 * @param {string[]|null} sourceIds
 * @param {string} language  e.g. 'en'
 * @param {number} audioLength  AudioLength.*
 * @param {number} audioFormat  AudioFormat.*  (null = DEEP_DIVE default)
 * @param {string|null} instructions  Custom prompt/instructions text
 * Returns { taskId, status }
 */
async function generateAudio(notebookId, sourceIds = null, language = 'en', audioLength = AudioLength.LONG, audioFormat = null, instructions = null, options = {}) {
  if (!sourceIds) {
    sourceIds = await getSourceIds(notebookId);
  }

  const sourceIdsTriple = sourceIds.map(sid => [[sid]]);
  const sourceIdsDouble = sourceIds.map(sid => [sid]);

  const params = [
    artifactClientOptions(),
    notebookId,
    [
      null,
      null,
      ArtifactTypeCode.AUDIO,
      sourceIdsTriple,
      null,
      null,
      [
        null,
        [
          instructions || null,  // custom instructions
          audioLength,           // length code
          null,
          sourceIdsDouble,
          language,
          null,
          audioFormat || null,   // format code (null = DEEP_DIVE default)
        ],
      ],
    ],
  ];

  return submitArtifact(notebookId, params, ArtifactTypeCode.AUDIO, options);
}

/**
 * Generate a video overview.
 * @param {string} notebookId
 * @param {string[]|null} sourceIds
 * @param {number} videoFormat  VideoFormat.* (default EXPLAINER)
 * @param {number} videoStyle   VideoStyle.* (default AUTO_SELECT)
 * @param {string|null} instructions  Custom prompt
 * @param {string} language e.g. 'en'
 * Returns { taskId, status }
 */
async function generateVideo(
  notebookId,
  sourceIds = null,
  videoFormat = VideoFormat.EXPLAINER,
  videoStyle = VideoStyle.AUTO_SELECT,
  instructions = null,
  language = 'en',
  stylePrompt = null,
  options = {}
) {
  if (!sourceIds) {
    sourceIds = await getSourceIds(notebookId);
  }

  const sourceIdsTriple = sourceIds.map(sid => [[sid]]);
  const sourceIdsDouble = sourceIds.map(sid => [sid]);

  if (videoStyle === VideoStyle.CUSTOM && !String(stylePrompt || '').trim()) {
    throw new Error('Custom video style requires a visual style prompt.');
  }

  const styleCode = videoStyle === VideoStyle.CUSTOM ? null : videoStyle;
  const videoConfig = [
    sourceIdsDouble,
    language,
    instructions || null,
    null,
    videoFormat || null,
    styleCode ?? null,
  ];
  if (videoStyle === VideoStyle.CUSTOM && stylePrompt) {
    videoConfig.push(stylePrompt);
  }

  const params = [
    artifactClientOptions(),
    notebookId,
    [
      null,
      null,
      ArtifactTypeCode.VIDEO,
      sourceIdsTriple,
      null,
      null,
      null,
      null,
      [
        null,
        null,
        videoConfig,
      ],
    ],
  ];

  return submitArtifact(notebookId, params, ArtifactTypeCode.VIDEO, options);
}

/**
 * Generate a report (Briefing Doc, Study Guide, Blog Post, or Custom).
 * @param {string} notebookId
 * @param {string[]|null} sourceIds
 * @param {string} reportFormat  ReportFormat.* string
 * @param {string|null} instructions  Custom prompt (required if reportFormat = CUSTOM)
 * @param {string} language e.g. 'en'
 * Returns { taskId, status }
 */
async function generateReport(
  notebookId,
  sourceIds = null,
  reportFormat = ReportFormat.STUDY_GUIDE,
  instructions = null,
  language = 'en',
  options = {}
) {
  if (!sourceIds) {
    sourceIds = await getSourceIds(notebookId);
  }

  const formatConfigs = {
    [ReportFormat.BRIEFING_DOC]: {
      title: 'Briefing Doc',
      description: 'Key insights and important quotes',
      prompt:
        'Create a comprehensive briefing document that includes an Executive Summary, detailed analysis of key themes, important quotes with context, and actionable insights.',
    },
    [ReportFormat.STUDY_GUIDE]: {
      title: 'Study Guide',
      description: 'Short-answer quiz, essay questions, glossary',
      prompt:
        'Create a comprehensive study guide that includes key concepts, short-answer practice questions, essay prompts for deeper exploration, and a glossary of important terms.',
    },
    [ReportFormat.BLOG_POST]: {
      title: 'Blog Post',
      description: 'Insightful takeaways in readable article format',
      prompt:
        'Write an engaging blog post that presents the key insights in an accessible, reader-friendly format. Include an attention-grabbing introduction, well-organized sections, and a compelling conclusion with takeaways.',
    },
    [ReportFormat.CUSTOM]: {
      title: 'Custom Report',
      description: 'Custom format',
      prompt: instructions || 'Create a report based on the provided sources.',
    },
  };

  const config = formatConfigs[reportFormat] || formatConfigs[ReportFormat.STUDY_GUIDE];
  const prompt = reportFormat === ReportFormat.CUSTOM
    ? config.prompt
    : (instructions ? `${config.prompt}\n\n${instructions}` : config.prompt);
  const sourceIdsTriple = sourceIds.map(sid => [[sid]]);
  const sourceIdsDouble = sourceIds.map(sid => [sid]);

  const params = [
    artifactClientOptions(),
    notebookId,
    [
      null,
      null,
      ArtifactTypeCode.REPORT,
      sourceIdsTriple,
      null,
      null,
      null,
      [
        null,
        [
          config.title,
          config.description,
          null,
          sourceIdsDouble,
          language,
          prompt,
          null,
          true,
        ],
      ],
    ],
  ];

  return submitArtifact(notebookId, params, ArtifactTypeCode.REPORT, options);
}

/**
 * Generate a quiz.
 * @param {string} notebookId
 * @param {string[]|null} sourceIds
 * @param {number} quantity  QuizQuantity.*
 * @param {number} difficulty  QuizDifficulty.*
 * @param {string|null} instructions  Custom prompt
 * Returns { taskId, status }
 */
async function generateQuiz(notebookId, sourceIds = null, quantity = QuizQuantity.STANDARD, difficulty = QuizDifficulty.MEDIUM, instructions = null, language = null, options = {}) {
  const excluded = quizTypeExclusions(options.questionTypes);
  const quizOptions = [quantity || null, difficulty || null];
  if (excluded.length) quizOptions.push(null, excluded);
  if (!sourceIds) {
    sourceIds = await getSourceIds(notebookId);
  }

  const sourceIdsTriple = sourceIds.map(sid => [[sid]]);

  const params = [
    artifactClientOptions(),
    notebookId,
    [
      null,
      null,
      ArtifactTypeCode.QUIZ,
      sourceIdsTriple,
      null,
      null,
      null,
      null,
      null,
      [
        null,
        [
          2, // Variant: quiz
          null,
          instructions || null,
          language || null,
          null,
          null,
          null,
          quizOptions,
        ],
      ],
    ],
  ];

  return submitArtifact(notebookId, params, ArtifactTypeCode.QUIZ, options);
}

/**
 * Generate flashcards (same RPC type as quiz, isFlashcard = true).
 * Returns { taskId, status }
 */
async function generateFlashcards(notebookId, sourceIds = null, quantity = QuizQuantity.STANDARD, difficulty = QuizDifficulty.MEDIUM, instructions = null, language = null, options = {}) {
  if (!sourceIds) {
    sourceIds = await getSourceIds(notebookId);
  }

  const sourceIdsTriple = sourceIds.map(sid => [[sid]]);

  const params = [
    artifactClientOptions(),
    notebookId,
    [
      null,
      null,
      ArtifactTypeCode.QUIZ,
      sourceIdsTriple,
      null,
      null,
      null,
      null,
      null,
      [
        null,
        [
          1, // Variant: flashcards
          null,
          instructions || null,
          language || null,
          null,
          null,
          [
            quantity || QuizQuantity.STANDARD,
            difficulty || QuizDifficulty.MEDIUM,
          ],
        ],
      ],
    ],
  ];

  return submitArtifact(notebookId, params, ArtifactTypeCode.QUIZ, options);
}

/**
 * Generate a slide deck.
 * @param {string} language e.g. 'en'
 * Returns { taskId, status }
 */
async function generateSlideDeck(
  notebookId,
  sourceIds = null,
  deckFormat = SlideDeckFormat.DETAILED_DECK,
  deckLength = SlideDeckLength.DEFAULT,
  instructions = null,
  language = 'en',
  options = {}
) {
  if (!sourceIds) {
    sourceIds = await getSourceIds(notebookId);
  }

  const sourceIdsTriple = sourceIds.map(sid => [[sid]]);

  const params = [
    artifactClientOptions(),
    notebookId,
    [
      null,
      null,
      ArtifactTypeCode.SLIDE_DECK,
      sourceIdsTriple,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      [
        [
          instructions || null,
          language,
          deckFormat || null,
          deckLength || null,
        ],
      ],
    ],
  ];

  return submitArtifact(notebookId, params, ArtifactTypeCode.SLIDE_DECK, options);
}

/**
 * Generate a mind map.
 * Mind maps use a dedicated RPC and return immediately on success.
 * Returns { taskId, status }
 */
async function generateMindMap(notebookId, sourceIds = null) {
  if (!sourceIds) {
    sourceIds = await getSourceIds(notebookId);
  }

  const sourceIdsNested = sourceIds.map(sid => [[sid]]);

  const params = [
    sourceIdsNested,
    null,
    null,
    null,
    null,
    ['interactive_mindmap', [['[CONTEXT]', '']], ''],
    null,
    [2, null, [1]],
  ];

  const result = await rpcCall(
    RPCMethod.GENERATE_MIND_MAP,
    params,
    `/notebook/${notebookId}`,
    true
  );

  let mindMapJson = null;
  if (Array.isArray(result) && result.length > 0 && Array.isArray(result[0]) && result[0].length > 0) {
    mindMapJson = result[0][0];
  }

  if (mindMapJson === null || mindMapJson === undefined) {
    throw new Error('Mind map generation returned no content');
  }

  let title = 'Mind Map';
  let content = mindMapJson;

  if (typeof mindMapJson === 'string') {
    try {
      const parsed = JSON.parse(mindMapJson);
      if (parsed && typeof parsed === 'object' && typeof parsed.name === 'string' && parsed.name.trim()) {
        title = parsed.name.trim();
      }
    } catch {
      // Keep raw string content.
    }
  } else if (typeof mindMapJson === 'object') {
    if (typeof mindMapJson.name === 'string' && mindMapJson.name.trim()) {
      title = mindMapJson.name.trim();
    }
    content = JSON.stringify(mindMapJson);
  } else {
    content = String(mindMapJson);
  }

  const note = await createNote(notebookId, title, String(content));
  return { taskId: note.id, status: 'completed' };
}

/**
 * Generate a data table.
 * @param {string} notebookId
 * @param {string[]|null} sourceIds
 * @param {string|null} instructions  Optional custom prompt.
 * @param {string} language e.g. 'en'
 * Returns { taskId, status }
 */
async function generateDataTable(notebookId, sourceIds = null, instructions = null, language = 'en') {
  if (!sourceIds) {
    sourceIds = await getSourceIds(notebookId);
  }

  const sourceIdsTriple = sourceIds.map(sid => [[sid]]);

  const params = [
    artifactClientOptions(),
    notebookId,
    [
      null,
      null,
      ArtifactTypeCode.DATA_TABLE,
      sourceIdsTriple,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      [
        null,
        [
          instructions || null,
          language,
        ],
      ],
    ],
  ];

  const result = await rpcCall(
    RPCMethod.CREATE_ARTIFACT, params,
    `/notebook/${notebookId}`,
    true
  );

  return parseGenerationResult(result, ArtifactTypeCode.DATA_TABLE);
}

/**
 * Generate an infographic.
 * @param {string} notebookId
 * @param {string[]|null} sourceIds
 * @param {string} language  e.g. 'en'
 * @param {number} orientation  InfographicOrientation.*
 * @param {number} detail  InfographicDetail.*
 * @param {number} style  InfographicStyle.*
 * @param {string|null} instructions  Optional custom prompt.
 * Returns { taskId, status }
 */
async function generateInfographic(
  notebookId,
  sourceIds = null,
  language = 'en',
  orientation = InfographicOrientation.LANDSCAPE,
  detail = InfographicDetail.STANDARD,
  style = InfographicStyle.AUTO_SELECT,
  instructions = null,
  options = {}
) {
  if (!sourceIds) {
    sourceIds = await getSourceIds(notebookId);
  }

  const sourceIdsTriple = sourceIds.map(sid => [[sid]]);

  const params = [
    artifactClientOptions(),
    notebookId,
    [
      null,
      null,
      ArtifactTypeCode.INFOGRAPHIC,
      sourceIdsTriple,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      [
        [
          instructions || null,
          language,
          null,
          orientation || null,
          detail || null,
          style || InfographicStyle.AUTO_SELECT,
        ],
      ],
    ],
  ];

  return submitArtifact(notebookId, params, ArtifactTypeCode.INFOGRAPHIC, options);
}

async function submitArtifact(notebookId, params, type, { later = false } = {}) {
  if (typeof later !== 'boolean') throw new TypeError('Invalid generation timing');
  // Web CreateArtifactRequest field 7 wraps the Generate later flag. Omitting
  // it keeps ordinary calls byte-compatible. Never retry a refused request.
  if (later) params.push(null, null, null, [true]);
  const result = await rpcCall(RPCMethod.CREATE_ARTIFACT, params, `/notebook/${notebookId}`, true);
  return parseGenerationResult(result, type);
}

function parseGenerationResult(result, expectedType = null) {
  if (!result || !Array.isArray(result) || result.length === 0) {
    throw mutationUncertainError(RPCMethod.CREATE_ARTIFACT, 'The response did not identify an artifact.');
  }

  const artifactData = Array.isArray(result[0]) ? result[0] : result;
  const taskId = typeof artifactData[0] === 'string' && /^[A-Za-z0-9_-]{10,}$/.test(artifactData[0])
    ? artifactData[0] : null;

  if (!taskId) {
    throw mutationUncertainError(RPCMethod.CREATE_ARTIFACT, 'The response did not identify an artifact.');
  }

  let status = 'in_progress';
  const statusCode = Array.isArray(artifactData) && artifactData.length > 4 ? artifactData[4] : null;
  switch (statusCode) {
    case ArtifactStatus.PROCESSING:
      status = 'in_progress';
      break;
    case ArtifactStatus.PENDING:
      status = 'pending';
      break;
    case ArtifactStatus.COMPLETED:
      status = isMediaArtifactReady(artifactData, expectedType ?? artifactData[2]) ? 'completed' : 'in_progress';
      break;
    case ArtifactStatus.FAILED:
      status = 'failed';
      break;
    case ArtifactStatus.SUGGESTED:
      status = 'suggested';
      break;
    case ArtifactStatus.PENDING_REVIEW:
      status = 'pending_review';
      break;
    case ArtifactStatus.SCHEDULED:
      status = 'scheduled';
      break;
    default:
      status = 'in_progress';
  }

  return { taskId: String(taskId), status, ...artifactMetadata(artifactData) };
}

// Optional listing fields never determine readiness or imply a length fallback.
function artifactMetadata(art) {
  const metadata = {};
  const type = art?.[2];
  const duration = type === ArtifactTypeCode.AUDIO ? art?.[6]?.[6]
    : type === ArtifactTypeCode.VIDEO ? art?.[8]?.[5] : null;
  if (Array.isArray(duration) && duration.length >= 1 && duration.length <= 2) {
    const [seconds, nanos = 0] = duration;
    if (Number.isSafeInteger(seconds) && seconds >= 0 && Number.isInteger(nanos) && nanos >= 0 && nanos < 1e9) {
      metadata.durationSeconds = seconds + nanos / 1e9;
    }
  }
  const sources = art?.[3];
  if (Array.isArray(sources) && sources.every(source => {
    const id = Array.isArray(source?.[0]) ? source[0][0] : source?.[0];
    return Array.isArray(source) && typeof id === 'string' && id.length > 0;
  })) metadata.sourceCount = sources.length;
  const slides = type === ArtifactTypeCode.SLIDE_DECK ? art?.[16]?.[2] : null;
  if (Array.isArray(slides) && slides.every(slide => Array.isArray(slide) && isValidMediaUrl(slide?.[0]?.[0]))) {
    metadata.slideCount = slides.length;
  }
  if (type === ArtifactTypeCode.AUDIO) {
    const config = art?.[6]?.[1];
    const options = {};
    if ([1, 2, 3].includes(config?.[1])) options.length = config[1];
    if (typeof config?.[4] === 'string' && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(config[4])) options.language = config[4];
    if ([1, 2, 3, 4].includes(config?.[6])) options.format = config[6];
    if (Array.isArray(config) && (config[0] === null || typeof config[0] === 'string')) options.instructionsPresent = !!config[0];
    if (Object.keys(options).length) metadata.serverAudioOptions = options;
  }
  return metadata;
}

function isValidMediaUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value);
}

function findInfographicUrl(artifact) {
  for (const item of [...artifact].reverse()) {
    if (!Array.isArray(item) || item.length <= 2) continue;
    const content = item[2];
    if (!Array.isArray(content) || content.length === 0) continue;
    const firstContent = content[0];
    if (!Array.isArray(firstContent) || firstContent.length <= 1) continue;
    const imageData = firstContent[1];
    if (!Array.isArray(imageData) || imageData.length === 0) continue;
    if (isValidMediaUrl(imageData[0])) {
      return imageData[0];
    }
  }
  return null;
}

function isMediaArtifactReady(artifact, typeCode) {
  try {
    switch (typeCode) {
      case ArtifactTypeCode.AUDIO: {
        const mediaList = artifact?.[6]?.[5];
        return Array.isArray(mediaList)
          && mediaList.length > 0
          && Array.isArray(mediaList[0])
          && isValidMediaUrl(mediaList[0][0]);
      }
      case ArtifactTypeCode.VIDEO: {
        // A video variant contains media entries. A preview URL alone is not a playable video.
        const variants = artifact?.[8];
        return Array.isArray(variants) && variants.some(variant =>
          Array.isArray(variant) && variant.some(entry =>
            Array.isArray(entry) && isValidMediaUrl(entry[0])));
      }
      case ArtifactTypeCode.INFOGRAPHIC:
        return !!findInfographicUrl(artifact);
      case ArtifactTypeCode.SLIDE_DECK:
        return isValidMediaUrl(artifact?.[16]?.[3]);
      default:
        return true;
    }
  } catch (_) {
    return ![
      ArtifactTypeCode.AUDIO,
      ArtifactTypeCode.VIDEO,
      ArtifactTypeCode.INFOGRAPHIC,
      ArtifactTypeCode.SLIDE_DECK,
    ].includes(typeCode);
  }
}

async function listArtifactStatuses(notebookId, readOptions = {}) {
  const params = [[2], notebookId, 'NOT artifact.status = "ARTIFACT_STATUS_SUGGESTED"'];
  // A status-tagged null is a failed read, not an empty listing (notebooklm-py #2432).
  const result = await rpcCall(
    RPCMethod.LIST_ARTIFACTS, params,
    `/notebook/${notebookId}`,
    true,
    { raiseOnNullStatus: true, ...readOptions }
  );

  if (!result || !Array.isArray(result) || result.length === 0) {
    return new Map();
  }

  const artifactsData = Array.isArray(result[0]) ? result[0] : result;
  const statuses = new Map();

  for (const art of artifactsData) {
    if (!Array.isArray(art) || art.length === 0) continue;
    const artifactId = String(extractFirstIdFromResult(art[0]) || art[0]);
    const statusCode = art.length > 4 ? art[4] : 0;
    const typeCode = art.length > 2 ? art[2] : 0;

    let status;
    switch (statusCode) {
      case ArtifactStatus.UNKNOWN: status = 'in_progress'; break;
      case ArtifactStatus.PROCESSING: status = 'in_progress'; break;
      case ArtifactStatus.PENDING: status = 'pending'; break;
      case ArtifactStatus.COMPLETED:
        status = isMediaArtifactReady(art, typeCode) ? 'completed' : 'in_progress';
        break;
      case ArtifactStatus.FAILED: status = 'failed'; break;
      case ArtifactStatus.SUGGESTED: status = 'suggested'; break;
      case ArtifactStatus.PENDING_REVIEW: status = 'pending_review'; break;
      case ArtifactStatus.SCHEDULED: status = 'scheduled'; break;
      default: status = 'unknown';
    }

    statuses.set(artifactId, { taskId: artifactId, status, typeCode, ...artifactMetadata(art) });
  }

  return statuses;
}



// =========================================================================
// Utilities
// =========================================================================

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Fetch the auto-generated title of a notebook from the NotebookLM API.
 * The title is generated after source ingestion and displayed to the user.
 *
 * NOTE: The exact GET_NOTEBOOK response shape is inferred (not confirmed from network
 * inspection). We search multiple positions defensively. This will never break the
 * pipeline -- it returns null silently if the title isn't found.
 *
 * @param {string} notebookId
 * @returns {Promise<string|null>}
 */
async function getNotebookTitle(notebookId) {
  // Params modeled after notebooklm-py GET_NOTEBOOK usage
  const params = [notebookId, null, requestTemplateOptions(), null, 0];
  let result;
  try {
    result = await rpcCall(
      RPCMethod.GET_NOTEBOOK, params,
      `/notebook/${notebookId}`
    );
  } catch (e) {
    console.warn('[API] getNotebookTitle RPC failed:', e.message);
    return null;
  }

  if (!Array.isArray(result) || result.length === 0) return null;

  // GET_NOTEBOOK returns a Project row with title at index 0 and ID at index 2.
  const nbInfo = result[0];
  if (!Array.isArray(nbInfo)) return null;
  const title = typeof nbInfo[0] === 'string' ? nbInfo[0].replace(/^thought\n/, '').trim() : '';
  return title && title.length <= 300 && !isLikelyOpaqueId(title) && !/^https?:\/\//i.test(title)
    ? title : null;
}

// ES module exports for use in background.js
// Best-effort account reads are coalesced, never cached or persisted.
let usageRead = null;
let usageReadStartedAt = 0;
export async function getUsage({ after = 0 } = {}) {
  // A popup/job-start request already in flight is not a fresh failure read.
  // Wait for it, then coalesce failures onto one request started after them.
  if (usageRead && usageReadStartedAt < after) await usageRead;
  if (!usageRead) usageReadStartedAt = Date.now();
  const startedAt = usageReadStartedAt;
  if (!usageRead) usageRead = (async () => {
    try {
      const options = { mode: 'optional', raiseOnNullStatus: true };
      const account = await rpcCall(RPCMethod.GET_ACCOUNT, [], '/', false, options);
      if (!meterEnabled(account)) return null;
      const snapshot = decodeUsage(await rpcCall(RPCMethod.LIST_QUOTA_SUMMARY, [null], '/', false, options));
      return snapshot ? { ...snapshot, startedAt } : null;
    } catch (_) { return null; }
  })().finally(() => { usageRead = null; });
  return usageRead;
}

export async function addTextSource(notebookId, title, content) {
  if (typeof content !== 'string' || !content.trim() || new TextEncoder().encode(content).length > 200000) throw new Error('Invalid page text');
  const params = [[[null, [String(title).slice(0, 300), content], null, 2, null, null, null, null, null, null, 1]], notebookId, requestTemplateOptions()];
  const result = await rpcCall(RPCMethod.ADD_SOURCE, params, `/notebook/${notebookId}`);
  const id = extractFirstIdFromResult(result);
  if (!id) throw mutationUncertainError(RPCMethod.ADD_SOURCE, 'Text import returned no source ID.');
  return { id, title };
}

export {
  fetchTokens,
  ensureTokens,
  getNotebookUrl,
  createNotebook,
  deleteNotebook,
  listCollections,
  addNotebookToCollection,
  addUrlSource,
  addFileSource,
  listSources,
  getNotebookTitle,
  generateAudio,
  generateVideo,
  generateReport,
  generateQuiz,
  generateFlashcards,
  generateInfographic,
  generateSlideDeck,
  generateMindMap,
  generateDataTable,
  listArtifactStatuses,
  ArtifactStatus,
  ArtifactTypeCode,
  AudioLength,
  AudioFormat,
  VideoFormat,
  VideoStyle,
  QuizQuantity,
  QuizDifficulty,
  ReportFormat,
  SlideDeckFormat,
  SlideDeckLength,
  InfographicOrientation,
  InfographicDetail,
  InfographicStyle,
  SourceStatus,
};

// Internal hooks used only by the deterministic Node test suite.
export const __testing = {
  setReadTimeout(ms) { _readTimeoutMs = ms; },
  RPCMethod,
  requestTemplateOptions,
  artifactClientOptions,
  collectionRequestOptions,
  rpcCall,
  extractFirstIdFromResult,
  resetTokens() {
    _csrfToken = null;
    _sessionId = null;
    _tokenFetchPromise = null;
    _tokenFetchRecovery = null;
    _baseUrl = DEFAULT_BASE_URL;
  },
  getBaseUrl() {
    return _baseUrl;
  },
  setRetrySleep(fn) {
    _retrySleep = typeof fn === 'function' ? fn : sleep;
  },
  setMutationTimeout(ms) {
    _mutationTimeoutMs = Number.isFinite(ms) && ms >= 0 ? ms : 15000;
  },
  parseChunkedResponse,
  uploadDeadlineMs,
};
