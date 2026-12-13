import test from 'node:test';
import assert from 'node:assert/strict';

import {
  __testing,
  addNotebookToCollection,
  addFileSource,
  addUrlSource,
  ArtifactStatus,
  createNotebook,
  ensureTokens,
  fetchTokens,
  generateAudio,
  AudioLength,
  AudioFormat,
  generateDataTable,
  generateFlashcards,
  generateInfographic,
  generateQuiz,
  generateReport,
  generateSlideDeck,
  generateVideo,
  getNotebookUrl,
  getNotebookTitle,
  InfographicDetail,
  InfographicOrientation,
  InfographicStyle,
  listArtifactStatuses,
  listCollections,
  listSources,
  QuizDifficulty,
  QuizQuantity,
  SourceStatus,
  VideoFormat,
  VideoStyle,
} from '../notebooklm-api.js';

const TOKEN_HTML = '"SNlM0e":"csrf-token","FdrFJe":"session-id"';

function mockResponse({ status = 200, body = '', headers = {}, url = 'https://notebooklm.google.com/' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    url,
    headers: new Headers(headers),
    async text() {
      return body;
    },
  };
}

function tokenResponse(token = 'csrf-token', url = 'https://notebook.google.com/') {
  return mockResponse({ body: `"SNlM0e":"${token}","FdrFJe":"session-id"`, url });
}

function rpcResponse(methodId, result) {
  const envelope = [['wrb.fr', methodId, JSON.stringify(result)]];
  return mockResponse({ body: `)]}'\n${JSON.stringify(envelope)}` });
}

function decodeRpcParams(options) {
  const body = new URLSearchParams(options.body);
  const request = JSON.parse(body.get('f.req'));
  return JSON.parse(request[0][0][1]);
}

function sourceRow(id, url) {
  return [[id], url, [null, null, null, null, null, null, null, [url]], [null, 2]];
}

function installFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options, calls.length);
  };
  return calls;
}

function reset() {
  __testing.resetTokens();
  __testing.setRetrySleep(async () => {});
  __testing.setMutationTimeout(15000);
  __testing.setReadTimeout(15000);
}

test.beforeEach(reset);

test('concurrent token requests share one authentication fetch', async () => {
  let release;
  const calls = installFetch(() => new Promise(resolve => { release = resolve; }));
  const first = ensureTokens();
  const second = ensureTokens();
  await Promise.resolve();
  assert.equal(calls.length, 1);
  release(tokenResponse());
  assert.deepEqual(await Promise.all([first, second]), [
    { csrfToken: 'csrf-token', sessionId: 'session-id' },
    { csrfToken: 'csrf-token', sessionId: 'session-id' },
  ]);
  assert.equal(calls.length, 1);
});

test('chunk parser preserves a JSON record spanning multiple lines', () => {
  const envelope = [['wrb.fr', __testing.RPCMethod.GET_NOTEBOOK,
    JSON.stringify([['A title', 'A prompt\nwith another line', 'notebook-id-12345']])]];
  const record = JSON.stringify(envelope, null, 2);
  const byteCount = new TextEncoder().encode(record).byteLength;
  assert.deepEqual(__testing.parseChunkedResponse(`${byteCount}\n${record}\n`), [envelope]);
});

test('notebook title reads only the confirmed title slot', async () => {
  installFetch(url => url.endsWith('/') ? tokenResponse()
    : rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [['Actual title', null, 'AbCdEfGhIjKlMnOp']]));
  assert.equal(await getNotebookTitle('AbCdEfGhIjKlMnOp'), 'Actual title');

  reset();
  installFetch(url => url.endsWith('/') ? tokenResponse()
    : rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [['AbCdEfGhIjKlMnOp', null, 'another-notebook-id']]));
  assert.equal(await getNotebookTitle('another-notebook-id'), null);
});

test('upload deadline scales to the bounded PDF size', () => {
  assert.equal(__testing.uploadDeadlineMs(0), 25000);
  assert.equal(__testing.uploadDeadlineMs(256 * 1024), 26000);
  assert.equal(__testing.uploadDeadlineMs(40 * 1024 * 1024), 185000);
});

test('URL import classifies explicit rejection without treating authentication or quota as PDF failures', async () => {
  for (const status of [400, 401, 403, 422, 429, 500]) {
    reset();
    installFetch(url => {
      if (url.endsWith('/')) return tokenResponse();
      const method = new URL(url).searchParams.get('rpcids');
      if (method === __testing.RPCMethod.GET_NOTEBOOK) return rpcResponse(method, [[null, []]]);
      return mockResponse({ status });
    });
    await assert.rejects(addUrlSource('notebook-id-12345', 'https://example.org/paper.pdf'), error =>
      [400, 422].includes(status) ? error.code === 'SOURCE_IMPORT_REJECTED' : error.code !== 'SOURCE_IMPORT_REJECTED');
  }
});

test('malformed URL mutation responses reconcile without repeating the mutation', async () => {
  let mutations = 0;
  let reads = 0;
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    const method = new URL(url).searchParams.get('rpcids');
    if (method === __testing.RPCMethod.GET_NOTEBOOK) {
      reads++;
      return rpcResponse(method, [[null, reads === 1 ? [] : [sourceRow('recovered-source-id', 'https://example.org/paper.pdf')]]]);
    }
    mutations++;
    return mockResponse({ body: 'incomplete response' });
  });
  const source = await addUrlSource('notebook-id-12345', 'https://example.org/paper.pdf');
  assert.equal(source.id, 'recovered-source-id');
  assert.equal(mutations, 1);
});

test('request option factories return fresh canonical envelopes', () => {
  const firstTemplate = __testing.requestTemplateOptions();
  const secondTemplate = __testing.requestTemplateOptions();
  firstTemplate[3][0] = 99;
  assert.deepEqual(secondTemplate, [
    2, null, null,
    [1, null, null, null, null, null, null, null, null, null, [1]],
  ]);

  const firstArtifact = __testing.artifactClientOptions();
  const secondArtifact = __testing.artifactClientOptions();
  firstArtifact[4][0][0] = 99;
  assert.deepEqual(secondArtifact, [
    2, null, null,
    [1, null, null, null, null, null, null, null, null, null, [1]],
    [[1, 4, 8, 2, 3, 6]],
  ]);

  const firstCollection = __testing.collectionRequestOptions();
  const secondCollection = __testing.collectionRequestOptions();
  firstCollection[3][10][1] = 99;
  assert.deepEqual(secondCollection, [
    2, null, null,
    [1, null, null, null, null, null, null, null, null, null, [1, 3]],
  ]);
});

test('lists account-level collections with the confirmed type-3 payload', async () => {
  let params;
  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    params = decodeRpcParams(options);
    return rpcResponse(__testing.RPCMethod.LIST_LABELS, [
      null,
      [
        ['Research', ['notebook-one', 'notebook-two'], 'collection-one', '📁'],
        ['Reading', null, 'collection-two', null],
      ],
    ]);
  });

  const collections = await listCollections();
  assert.deepEqual(params, [__testing.collectionRequestOptions(), null, 3]);
  assert.deepEqual(collections, [
    {
      id: 'collection-one',
      name: 'Research',
      emoji: '📁',
      notebookIds: ['notebook-one', 'notebook-two'],
    },
    {
      id: 'collection-two',
      name: 'Reading',
      emoji: null,
      notebookIds: [],
    },
  ]);
});

test('collection listing fails loudly when the wire row changes shape', async () => {
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    return rpcResponse(__testing.RPCMethod.LIST_LABELS, [null, [['Missing ID']]]);
  });

  await assert.rejects(
    () => listCollections(),
    /COLLECTION_SCHEMA_CHANGED/
  );
});

test('adds a new notebook to an existing collection and confirms membership', async () => {
  const listRows = [
    [null, [['Research', [], 'collection-one', '📁']]],
    [null, [['Research', ['notebook-one'], 'collection-one', '📁']]],
  ];
  let listCall = 0;
  let updateParams;

  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    const methodId = new URL(url).searchParams.get('rpcids');
    if (methodId === __testing.RPCMethod.LIST_LABELS) {
      return rpcResponse(methodId, listRows[listCall++]);
    }
    if (methodId === __testing.RPCMethod.UPDATE_LABEL) {
      updateParams = decodeRpcParams(options);
      return rpcResponse(methodId, []);
    }
    throw new Error(`Unexpected RPC ${methodId}`);
  });

  const collection = await addNotebookToCollection('collection-one', 'notebook-one');
  assert.equal(collection.notebookIds.includes('notebook-one'), true);
  assert.equal(listCall, 2);
  assert.deepEqual(updateParams, [
    __testing.collectionRequestOptions(),
    null,
    'collection-one',
    [[null, null, null, [['notebook-one']]], []],
    3,
  ]);
});

test('does not mutate collection membership when the notebook is already present', async () => {
  let updateCalls = 0;
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    const methodId = new URL(url).searchParams.get('rpcids');
    if (methodId === __testing.RPCMethod.LIST_LABELS) {
      return rpcResponse(methodId, [
        null,
        [['Research', ['notebook-one'], 'collection-one', null]],
      ]);
    }
    if (methodId === __testing.RPCMethod.UPDATE_LABEL) updateCalls++;
    throw new Error(`Unexpected RPC ${methodId}`);
  });

  const collection = await addNotebookToCollection('collection-one', 'notebook-one');
  assert.equal(collection.alreadyMember, true);
  assert.equal(updateCalls, 0);
});

test('reconciles a committed collection assignment after its response stalls', async () => {
  __testing.setMutationTimeout(1);
  let listCall = 0;
  let updateCalls = 0;

  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    const methodId = new URL(url).searchParams.get('rpcids');
    if (methodId === __testing.RPCMethod.LIST_LABELS) {
      const members = listCall++ === 0 ? [] : ['notebook-one'];
      return rpcResponse(methodId, [
        null,
        [['Research', members, 'collection-one', null]],
      ]);
    }
    if (methodId === __testing.RPCMethod.UPDATE_LABEL) {
      updateCalls++;
      const response = mockResponse();
      response.text = async () => new Promise(() => {});
      return response;
    }
    throw new Error(`Unexpected RPC ${methodId}`);
  });

  const collection = await addNotebookToCollection('collection-one', 'notebook-one');
  assert.equal(collection.recovered, true);
  assert.equal(collection.notebookIds.includes('notebook-one'), true);
  assert.equal(updateCalls, 1);
  assert.equal(listCall, 2);
});

test('visual style enums match the current NotebookLM wire values', () => {
  assert.deepEqual(VideoStyle, {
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
  });
  assert.deepEqual(InfographicStyle, {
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
  });
});

test('artifact status and quiz quantity enums match current wire values', () => {
  assert.deepEqual(ArtifactStatus, {
    UNKNOWN: 0,
    PENDING: 1,
    PROCESSING: 2,
    COMPLETED: 3,
    FAILED: 4,
    SUGGESTED: 5,
    PENDING_REVIEW: 6,
    SCHEDULED: 7,
  });
  assert.deepEqual(QuizQuantity, {
    FEWER: 1,
    STANDARD: 2,
    MORE: 3,
  });
});

test('authentication prefers the renamed NotebookLM host', async () => {
  const calls = installFetch(url => {
    assert.equal(url, 'https://notebook.google.com/');
    return tokenResponse('new-host-token', url);
  });

  await fetchTokens();
  assert.equal(calls.length, 1);
  assert.equal(__testing.getBaseUrl(), 'https://notebook.google.com');
  assert.equal(getNotebookUrl('notebook-id'), 'https://notebook.google.com/notebook/notebook-id');
});

test('authentication falls back to the supported legacy host', async () => {
  const calls = installFetch(url => {
    if (url === 'https://notebook.google.com/') {
      return mockResponse({
        body: TOKEN_HTML,
        url: 'https://accounts.google.com/ServiceLogin',
      });
    }
    if (url === 'https://notebooklm.google.com/') {
      return tokenResponse('legacy-host-token', url);
    }
    throw new Error(`Unexpected URL ${url}`);
  });

  await fetchTokens();
  assert.deepEqual(calls.map(call => call.url), [
    'https://notebook.google.com/',
    'https://notebooklm.google.com/',
  ]);
  assert.equal(__testing.getBaseUrl(), 'https://notebooklm.google.com');
  assert.equal(getNotebookUrl('notebook-id'), 'https://notebooklm.google.com/notebook/notebook-id');
});

test('notebook creation uses the migrated template block', async () => {
  let params;
  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    params = decodeRpcParams(options);
    return rpcResponse(__testing.RPCMethod.CREATE_NOTEBOOK, ['Compatibility test', null, 'notebook-id-12345']);
  });

  const notebook = await createNotebook('Compatibility test');
  assert.equal(notebook.id, 'notebook-id-12345');
  assert.deepEqual(params, ['Compatibility test', null, null, __testing.requestTemplateOptions()]);
});

test('URL source addition uses the migrated source spec and template block', async () => {
  let params;
  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    const methodId = new URL(url).searchParams.get('rpcids');
    if (methodId === __testing.RPCMethod.GET_NOTEBOOK) {
      return rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [[null, []]]);
    }
    params = decodeRpcParams(options);
    return rpcResponse(__testing.RPCMethod.ADD_SOURCE, [['source-id-12345']]);
  });

  await addUrlSource('notebook-id-12345', 'https://example.com/source');
  assert.deepEqual(params, [
    [[null, null, ['https://example.com/source'], null, null, null, null, null, null, null, 1]],
    'notebook-id-12345',
    __testing.requestTemplateOptions(),
  ]);
});

test('URL source addition reconciles a committed mutation after its response stalls', async () => {
  const sourceUrl = 'https://example.com/committed-source';
  __testing.setMutationTimeout(1);
  let probeCount = 0;

  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();

    const methodId = new URL(url).searchParams.get('rpcids');
    if (methodId === __testing.RPCMethod.ADD_SOURCE) {
      const response = mockResponse();
      response.text = async () => new Promise(() => {});
      return response;
    }

    if (methodId === __testing.RPCMethod.GET_NOTEBOOK) {
      probeCount++;
      if (probeCount === 1) {
        return rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [[null, []]]);
      }
      const metadata = [null, null, null, null, null, null, null, [sourceUrl]];
      const source = [['source-id-committed'], sourceUrl, metadata, [null, 2]];
      return rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [[null, [source]]]);
    }

    throw new Error(`Unexpected URL ${url}`);
  });

  const source = await addUrlSource('notebook-id-12345', sourceUrl);
  assert.equal(source.id, 'source-id-committed');
  assert.equal(source.title, sourceUrl);
  assert.equal(source.url, sourceUrl);
  assert.equal(probeCount, 2);
});

test('URL source recovery ignores a matching source that predates the mutation', async () => {
  const sourceUrl = 'https://example.com/repeated-source';
  __testing.setMutationTimeout(1);
  let getNotebookCalls = 0;
  let addSourceCalls = 0;

  installFetch((url) => {
    if (url.endsWith('/')) return tokenResponse();
    const methodId = new URL(url).searchParams.get('rpcids');
    if (methodId === __testing.RPCMethod.GET_NOTEBOOK) {
      getNotebookCalls++;
      const oldSource = sourceRow('source-id-old', sourceUrl);
      const sources = [oldSource];
      if (getNotebookCalls > 1) {
        sources.push(sourceRow('source-id-new', sourceUrl));
      }
      return rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [[null, sources]]);
    }
    if (methodId === __testing.RPCMethod.ADD_SOURCE) {
      addSourceCalls++;
      const response = mockResponse();
      response.text = async () => new Promise(() => {});
      return response;
    }
    throw new Error(`Unexpected URL ${url}`);
  });

  const source = await addUrlSource('notebook-id-12345', sourceUrl);
  assert.equal(source.id, 'source-id-new');
  assert.equal(addSourceCalls, 1);
  assert.equal(getNotebookCalls, 2);
});

test('URL source recovery does not report an older match as newly created', async () => {
  const sourceUrl = 'https://example.com/existing-only';
  let getNotebookCalls = 0;
  let addSourceCalls = 0;

  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    const methodId = new URL(url).searchParams.get('rpcids');
    if (methodId === __testing.RPCMethod.GET_NOTEBOOK) {
      getNotebookCalls++;
      return rpcResponse(
        __testing.RPCMethod.GET_NOTEBOOK,
        [[null, [sourceRow('source-id-old', sourceUrl)]]]
      );
    }
    if (methodId === __testing.RPCMethod.ADD_SOURCE) {
      addSourceCalls++;
      return mockResponse({ status: 503 });
    }
    throw new Error(`Unexpected URL ${url}`);
  });

  await assert.rejects(
    () => addUrlSource('notebook-id-12345', sourceUrl),
    error => error.code === 'TRANSIENT_MUTATION_UNCERTAIN'
  );
  assert.equal(addSourceCalls, 1);
  assert.equal(getNotebookCalls, 4);
});

test('URL source recovery refuses an ambiguous set of new matches', async () => {
  const sourceUrl = 'https://example.com/ambiguous';
  let getNotebookCalls = 0;

  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    const methodId = new URL(url).searchParams.get('rpcids');
    if (methodId === __testing.RPCMethod.GET_NOTEBOOK) {
      getNotebookCalls++;
      const sources = getNotebookCalls === 1
        ? []
        : [sourceRow('source-id-one', sourceUrl), sourceRow('source-id-two', sourceUrl)];
      return rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [[null, sources]]);
    }
    if (methodId === __testing.RPCMethod.ADD_SOURCE) {
      return mockResponse({ status: 503 });
    }
    throw new Error(`Unexpected URL ${url}`);
  });

  await assert.rejects(
    () => addUrlSource('notebook-id-12345', sourceUrl),
    error => error.code === 'SOURCE_RECOVERY_AMBIGUOUS'
  );
  assert.equal(getNotebookCalls, 2);
});

test('file upload registers with the migrated block and sends the MIME type', async () => {
  let registerParams;
  let uploadStartHeaders;
  let finalized = false;
  installFetch((url, options) => {
    if (url === 'https://notebook.google.com/') return tokenResponse();
    if (url.includes('batchexecute')) {
      registerParams = decodeRpcParams(options);
      return rpcResponse(__testing.RPCMethod.ADD_SOURCE_FILE, [['source-id-12345']]);
    }
    if (url.startsWith('https://notebook.google.com/upload/_/')) {
      uploadStartHeaders = options.headers;
      return mockResponse({ headers: { 'x-goog-upload-url': 'https://upload.example/finalize' } });
    }
    if (url === 'https://upload.example/finalize') {
      finalized = true;
      return mockResponse({ headers: { 'x-goog-upload-status': 'final' } });
    }
    throw new Error(`Unexpected URL ${url}`);
  });

  await addFileSource('notebook-id-12345', 'paper.pdf', [1, 2, 3], 'application/pdf');
  assert.deepEqual(registerParams, [
    [['paper.pdf']],
    'notebook-id-12345',
    __testing.requestTemplateOptions(),
  ]);
  assert.equal(uploadStartHeaders['x-goog-upload-header-content-type'], 'application/pdf');
  assert.equal(finalized, true);
});

test('all CREATE_ARTIFACT builders use the full capability envelope', async () => {
  const captured = [];
  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    captured.push(decodeRpcParams(options));
    return rpcResponse(__testing.RPCMethod.CREATE_ARTIFACT, [['artifact-id-12345']]);
  });

  const notebookId = 'notebook-id-12345';
  const sourceIds = ['source-id-12345'];
  await generateAudio(notebookId, sourceIds);
  await generateVideo(notebookId, sourceIds);
  await generateReport(notebookId, sourceIds);
  await generateQuiz(notebookId, sourceIds);
  await generateFlashcards(notebookId, sourceIds);
  await generateSlideDeck(notebookId, sourceIds);
  await generateDataTable(notebookId, sourceIds);
  await generateInfographic(notebookId, sourceIds);

  assert.equal(captured.length, 8);
  for (const params of captured) {
    assert.deepEqual(params[0], __testing.artifactClientOptions());
  }
});

test('English audio lengths retain native request positions with explicit and default options', async () => {
  const captured = [];
  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    captured.push(decodeRpcParams(options));
    return rpcResponse(__testing.RPCMethod.CREATE_ARTIFACT, [['artifact-id-12345']]);
  });
  for (const length of [AudioLength.SHORT, AudioLength.DEFAULT, AudioLength.LONG]) {
    await generateAudio('notebook-id-12345', ['source-id-12345'], 'en', length, AudioFormat.DEEP_DIVE, 'Focus on methods');
    assert.deepEqual(captured.at(-1)[2][6], [null, ['Focus on methods', length, null, [['source-id-12345']], 'en', null, 1]]);
  }
  await generateAudio('notebook-id-12345', ['source-id-12345']);
  assert.equal(captured.at(-1)[2][6][1][1], 3);
});

test('artifact metadata decodes duration and counts without retaining prompts or source identifiers', async () => {
  const audio = ['audio-id', 'Title', 1, [[['source-id']]], 3];
  // Sanitized October 16 live shape. Text and identifiers are synthetic.
  audio[6] = [null, ['private prompt', 2, null, [['source-id']], 'en', null, 1], null, null, null,
    [['https://example.org/audio.m4a']], [1511, 80000000]];
  const video = ['video-id', 'Title', 3, [], 3];
  video[8] = [null, null, null, null, [], [0]];
  const slides = ['slides-id', 'Title', 8, [[['source-id']]], 3];
  slides[16] = [null, null, [[['https://example.org/slide.png'], 'alt', 'text']], 'https://example.org/slides.pdf'];
  installFetch((url) => url.endsWith('/') ? tokenResponse() : rpcResponse(__testing.RPCMethod.LIST_ARTIFACTS, [[audio, video, slides]]));
  const result = await listArtifactStatuses('notebook-id');
  assert.equal(result.get('audio-id').durationSeconds, 1511.08);
  assert.equal(result.get('audio-id').sourceCount, 1);
  assert.deepEqual(result.get('audio-id').serverAudioOptions, { length: 2, language: 'en', format: 1, instructionsPresent: true });
  assert.equal(result.get('video-id').durationSeconds, 0);
  assert.equal(result.get('video-id').sourceCount, 0);
  assert.equal(result.get('slides-id').slideCount, 1);
  assert.doesNotMatch(JSON.stringify([...result.values()]), /private prompt|source-id|example.org/);
});

test('malformed and absent metadata stays unknown without breaking status reads', async () => {
  for (const duration of [null, [], [-1], ['10'], [true], [NaN], [Infinity], [1, -1], [1, 1e9], [1, '2'], [1, 2, 3]]) {
    const audio = ['audio-id', 'Title', 1, [null], 3];
    audio[6] = [null, [null, 99, null, null, 'bad language', null, 9], null, null, null, [['https://example.org/audio']], duration];
    installFetch((url) => url.endsWith('/') ? tokenResponse() : rpcResponse(__testing.RPCMethod.LIST_ARTIFACTS, [[audio]]));
    const item = (await listArtifactStatuses('notebook-id')).get('audio-id');
    assert.equal(item.status, 'completed');
    assert.equal(item.durationSeconds, undefined);
    assert.equal(item.sourceCount, undefined);
    assert.deepEqual(item.serverAudioOptions, { instructionsPresent: false });
  }
});

test('quiz and flashcard options serialize as quantity then difficulty', async () => {
  const captured = [];
  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    captured.push(decodeRpcParams(options));
    return rpcResponse(__testing.RPCMethod.CREATE_ARTIFACT, [['artifact-id-12345']]);
  });

  await generateQuiz(
    'notebook-id-12345', ['source-id-12345'],
    QuizQuantity.MORE, QuizDifficulty.HARD
  );
  await generateFlashcards(
    'notebook-id-12345', ['source-id-12345'],
    QuizQuantity.FEWER, QuizDifficulty.HARD
  );

  await generateQuiz('notebook-id-12345', ['source-id-12345'], 3, 3, 'test', 'ko');
  await generateFlashcards('notebook-id-12345', ['source-id-12345'], 1, 3, 'test', 'ko');
  assert.deepEqual(captured.slice(2).map(params => params[2][9][1].slice(2, 4)), [['test', 'ko'], ['test', 'ko']]);
  assert.deepEqual(captured[0][2][9][1][7], [3, 3]);
  assert.deepEqual(captured[1][2][9][1][6], [1, 3]);
});

test('video styles use corrected wire values and custom prompt serialization', async () => {
  const captured = [];
  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    captured.push(decodeRpcParams(options));
    return rpcResponse(__testing.RPCMethod.CREATE_ARTIFACT, [['artifact-id-12345']]);
  });

  await generateVideo(
    'notebook-id-12345', ['source-id-12345'], VideoFormat.EXPLAINER,
    VideoStyle.WHITEBOARD, 'Explain the evidence', 'en'
  );
  await generateVideo(
    'notebook-id-12345', ['source-id-12345'], VideoFormat.EXPLAINER,
    VideoStyle.CUSTOM, 'Explain the evidence', 'en', 'Use monochrome line art'
  );

  assert.equal(captured[0][2][8][2][5], 3);
  assert.equal(captured[1][2][8][2][5], null);
  assert.equal(captured[1][2][8][2][6], 'Use monochrome line art');
});

test('infographic native style is placed in the sixth configuration slot', async () => {
  let params;
  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    params = decodeRpcParams(options);
    return rpcResponse(__testing.RPCMethod.CREATE_ARTIFACT, [['artifact-id-12345']]);
  });

  await generateInfographic(
    'notebook-id-12345', ['source-id-12345'], 'ko',
    InfographicOrientation.PORTRAIT, InfographicDetail.DETAILED,
    InfographicStyle.SCIENTIFIC, 'Use a timeline layout'
  );

  assert.deepEqual(params[2][14][0], ['Use a timeline layout', 'ko', null, 2, 3, 11]);
});

test('safe reads retry 429 and 5xx responses and honor Retry-After', async () => {
  const sleeps = [];
  __testing.setRetrySleep(async ms => sleeps.push(ms));
  let rpcAttempts = 0;
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    rpcAttempts++;
    if (rpcAttempts === 1) return mockResponse({ status: 429, headers: { 'retry-after': '0' } });
    if (rpcAttempts === 2) return mockResponse({ status: 503 });
    return rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [[null, []]]);
  });

  const sources = await listSources('notebook-id-12345');
  assert.deepEqual(sources, []);
  assert.equal(rpcAttempts, 3);
  assert.deepEqual(sleeps, [0, 2000]);
});

test('safe reads retry network failures', async () => {
  let rpcAttempts = 0;
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    rpcAttempts++;
    if (rpcAttempts < 3) throw new Error('connection reset');
    return rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [[null, []]]);
  });

  await listSources('notebook-id-12345');
  assert.equal(rpcAttempts, 3);
});

test('safe read retry exhaustion returns an actionable error', async () => {
  let rpcAttempts = 0;
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    rpcAttempts++;
    return mockResponse({ status: 503 });
  });

  await assert.rejects(
    () => listSources('notebook-id-12345'),
    /failed after 3 attempts/
  );
  assert.equal(rpcAttempts, 3);
});

test('confirmed authentication failure refreshes tokens and retries once', async () => {
  let homepageCalls = 0;
  let rpcAttempts = 0;
  installFetch(url => {
    if (url.endsWith('/')) {
      homepageCalls++;
      return tokenResponse(`csrf-${homepageCalls}`);
    }
    rpcAttempts++;
    if (rpcAttempts === 1) return mockResponse({ status: 401 });
    return rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [[null, []]]);
  });

  await listSources('notebook-id-12345');
  assert.equal(homepageCalls, 2);
  assert.equal(rpcAttempts, 2);
});

test('mutating calls are not retried after an ambiguous transient failure', async () => {
  let rpcAttempts = 0;
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    rpcAttempts++;
    return mockResponse({ status: 503 });
  });

  await assert.rejects(
    () => createNotebook('Do not duplicate'),
    error => error.code === 'TRANSIENT_MUTATION_UNCERTAIN'
  );
  assert.equal(rpcAttempts, 1);
});

test('mutating calls are not retried after a network failure', async () => {
  let rpcAttempts = 0;
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    rpcAttempts++;
    throw new Error('connection reset');
  });

  await assert.rejects(
    () => createNotebook('Do not duplicate'),
    error => error.code === 'TRANSIENT_MUTATION_UNCERTAIN'
  );
  assert.equal(rpcAttempts, 1);
});

test('completed media waits for its URL before reporting completion', async () => {
  let rpcAttempts = 0;
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    rpcAttempts++;
    const artifact = [];
    artifact[0] = 'artifact-id-12345';
    artifact[2] = 1;
    artifact[4] = 3;
    if (rpcAttempts === 2) {
      artifact[6] = [];
      artifact[6][5] = [['https://media.example/audio.mp3']];
    }
    return rpcResponse(__testing.RPCMethod.LIST_ARTIFACTS, [[artifact]]);
  });

  const settling = await listArtifactStatuses('notebook-id-12345');
  const ready = await listArtifactStatuses('notebook-id-12345');
  assert.equal(settling.get('artifact-id-12345').status, 'in_progress');
  assert.equal(ready.get('artifact-id-12345').status, 'completed');
});

test('artifact status 1 is pending and status 2 is processing', async () => {
  let rpcAttempts = 0;
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    rpcAttempts++;
    const artifact = [];
    artifact[0] = 'artifact-id-12345';
    artifact[2] = 2;
    artifact[4] = rpcAttempts;
    return rpcResponse(__testing.RPCMethod.LIST_ARTIFACTS, [[artifact]]);
  });

  const pending = await listArtifactStatuses('notebook-id-12345');
  const processing = await listArtifactStatuses('notebook-id-12345');
  assert.equal(pending.get('artifact-id-12345').status, 'pending');
  assert.equal(processing.get('artifact-id-12345').status, 'in_progress');
});

test('unknown artifact status keeps polling and generic values are not IDs', async () => {
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    const artifact = Array(5).fill(null);
    artifact[0] = 'artifact-id-12345';
    artifact[2] = 1;
    artifact[4] = 0;
    return rpcResponse(__testing.RPCMethod.LIST_ARTIFACTS, [[artifact]]);
  });

  const statuses = await listArtifactStatuses('notebook-id-12345');
  assert.equal(statuses.get('artifact-id-12345').status, 'in_progress');
  for (const value of ['application', 'study_guide', 'PENDING_REVIEW', '1725000000000']) {
    assert.equal(__testing.extractFirstIdFromResult(value), null);
  }
  assert.equal(__testing.extractFirstIdFromResult('artifact-id-12345'), 'artifact-id-12345');
  assert.equal(__testing.extractFirstIdFromResult('AbCdEfGhIjKlMnOp'), 'AbCdEfGhIjKlMnOp');
});

test('scheduled artifact responses preserve nonterminal status without requesting deferral', async () => {
  const artifact = ['artifact-id-scheduled', 'Deferred audio', 1, null, 7];
  let createdParams;
  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    if (url.includes(__testing.RPCMethod.CREATE_ARTIFACT)) {
      const request = JSON.parse(new URLSearchParams(options.body).get('f.req'));
      createdParams = JSON.parse(request[0][0][1]);
      return rpcResponse(__testing.RPCMethod.CREATE_ARTIFACT, [artifact]);
    }
    return rpcResponse(__testing.RPCMethod.LIST_ARTIFACTS, [[artifact]]);
  });
  assert.equal(ArtifactStatus.SCHEDULED, 7);
  assert.equal((await generateAudio('notebook-id-12345', ['source-id-12345'])).status, 'scheduled');
  assert.equal(createdParams.length, 3, 'ordinary audio must not opt into deferred generation');
  assert.equal((await listArtifactStatuses('notebook-id-12345')).get(artifact[0]).status, 'scheduled');
});

function nullStatusResponse(methodId, status) {
  const envelope = [['wrb.fr', methodId, null, null, null, status, 'generic']];
  return mockResponse({ body: `)]}'\n${JSON.stringify(envelope)}` });
}

test('artifact listing treats a status-tagged null as a failed read', async () => {
  let rpcAttempts = 0;
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    rpcAttempts++;
    return nullStatusResponse(__testing.RPCMethod.LIST_ARTIFACTS, [14]);
  });

  await assert.rejects(
    () => listArtifactStatuses('notebook-id-12345'),
    error => error.code === 'RPC_NULL_STATUS' && error.rpcCode === 14
  );
  assert.equal(rpcAttempts, 1);
});

test('artifact listing keeps plain nulls, empty listings, and unrecognized payloads empty', async () => {
  for (const response of [
    () => nullStatusResponse(__testing.RPCMethod.LIST_ARTIFACTS, null),
    () => nullStatusResponse(__testing.RPCMethod.LIST_ARTIFACTS, [0]),
    () => nullStatusResponse(__testing.RPCMethod.LIST_ARTIFACTS, [99]),
    () => nullStatusResponse(__testing.RPCMethod.LIST_ARTIFACTS, [true]),
    () => rpcResponse(__testing.RPCMethod.LIST_ARTIFACTS, []),
    () => rpcResponse(__testing.RPCMethod.LIST_ARTIFACTS, [[]]),
  ]) {
    reset();
    installFetch(url => url.endsWith('/') ? tokenResponse() : response());
    assert.equal((await listArtifactStatuses('notebook-id-12345')).size, 0);
  }
});

test('artifact listing refreshes once after an unauthenticated null status', async () => {
  let homepageCalls = 0;
  let rpcAttempts = 0;
  installFetch(url => {
    if (url.endsWith('/')) {
      homepageCalls++;
      return tokenResponse(`csrf-${homepageCalls}`);
    }
    rpcAttempts++;
    if (rpcAttempts === 1) return nullStatusResponse(__testing.RPCMethod.LIST_ARTIFACTS, [16]);
    const artifact = Array(5).fill(null);
    artifact[0] = 'artifact-id-12345';
    artifact[2] = 2;
    artifact[4] = 2;
    return rpcResponse(__testing.RPCMethod.LIST_ARTIFACTS, [[artifact]]);
  });

  const statuses = await listArtifactStatuses('notebook-id-12345');
  assert.equal(statuses.get('artifact-id-12345').status, 'in_progress');
  assert.equal(homepageCalls, 2);
  assert.equal(rpcAttempts, 2);

  reset();
  installFetch(url => url.endsWith('/') ? tokenResponse()
    : nullStatusResponse(__testing.RPCMethod.LIST_ARTIFACTS, [16]));
  await assert.rejects(() => listArtifactStatuses('notebook-id-12345'), /AUTH_REQUIRED/);
});

test('calls without the opt-in keep their existing null handling', async () => {
  installFetch(url => url.endsWith('/') ? tokenResponse()
    : nullStatusResponse(__testing.RPCMethod.GET_NOTEBOOK, [13]));
  await assert.rejects(
    () => listSources('notebook-id-12345'),
    error => error.code !== 'RPC_NULL_STATUS' && /No result found/.test(error.message)
  );
});

test('notebook creation reads the ID field instead of a title or nested IDs', async () => {
  for (const wrap of [false, true]) {
    reset();
    const row = ['Pharmacology', [['unrelated-source-id']], 'notebook-id-12345'];
    installFetch(url => url.endsWith('/') ? tokenResponse()
      : rpcResponse(__testing.RPCMethod.CREATE_NOTEBOOK, wrap ? [row] : row));
    assert.equal((await createNotebook('Pharmacology')).id, 'notebook-id-12345');
  }
  for (const result of [['Pharmacology'], ['Pharmacology', null, null], { id: 'notebook-id-12345' }]) {
    reset();
    let writes = 0;
    installFetch(url => {
      if (url.endsWith('/')) return tokenResponse();
      writes++;
      return rpcResponse(__testing.RPCMethod.CREATE_NOTEBOOK, result);
    });
    await assert.rejects(createNotebook('Pharmacology'), { code: 'TRANSIENT_MUTATION_UNCERTAIN' });
    assert.equal(writes, 1);
  }
});

test('missing mutation envelopes and malformed artifact IDs remain uncertain', async () => {
  for (const method of [__testing.RPCMethod.CREATE_ARTIFACT, __testing.RPCMethod.UPDATE_NOTE]) {
    reset();
    let writes = 0;
    installFetch(url => {
      if (url.endsWith('/')) return tokenResponse();
      writes++;
      return mockResponse({ body: 'truncated response' });
    });
    await assert.rejects(__testing.rpcCall(method, [], '/', method === __testing.RPCMethod.UPDATE_NOTE),
      { code: 'TRANSIENT_MUTATION_UNCERTAIN' });
    assert.equal(writes, 1);
  }
  for (const result of [[], [[null, 'Pharmacology', 1, null, 3]]]) {
    reset();
    installFetch(url => url.endsWith('/') ? tokenResponse() : rpcResponse(__testing.RPCMethod.CREATE_ARTIFACT, result));
    await assert.rejects(generateAudio('notebook-id-12345', ['source-id-12345']),
      { code: 'TRANSIENT_MUTATION_UNCERTAIN' });
  }
  reset();
  installFetch(url => url.endsWith('/') ? tokenResponse() : mockResponse({
    body: `)]}'\n${JSON.stringify([['wrb.fr', __testing.RPCMethod.UPDATE_NOTE, 'not-json']])}`,
  }));
  await assert.rejects(__testing.rpcCall(__testing.RPCMethod.UPDATE_NOTE, [], '/', true),
    { code: 'TRANSIENT_MUTATION_UNCERTAIN' });
});

test('initial completed media needs usable output for each media artifact type', async () => {
  const cases = [
    [generateAudio, 1, artifact => { artifact[6] = []; artifact[6][5] = [['https://example.org/audio.mp3']]; }],
    [generateVideo, 3, artifact => { artifact[8] = [null, null, null, null,
      [['https://example.org/video.mp4', 4, 'video/mp4']]]; }],
    [generateInfographic, 7, artifact => { artifact[14] = [null, null, [[null, ['https://example.org/image.png']]]]; }],
    [generateSlideDeck, 8, artifact => { artifact[16] = [null, null, null, 'https://example.org/slides.pdf']; }],
  ];
  for (const [generate, type, addMedia] of cases) {
    reset();
    const artifact = ['artifact-id-12345', 'A title', type, null, 3];
    installFetch(url => url.endsWith('/') ? tokenResponse() : rpcResponse(__testing.RPCMethod.CREATE_ARTIFACT, [artifact]));
    assert.equal((await generate('notebook-id-12345', ['source-id-12345'])).status, 'in_progress');
    addMedia(artifact);
    assert.equal((await generate('notebook-id-12345', ['source-id-12345'])).status, 'completed');
  }
});

test('video completion needs a playable nested entry on creation and polling', async () => {
  // Sanitized shape from notebooklm-py f72b808, tests/cassettes/web/artifacts_list_video.yaml.
  const url = 'https://example.org/video.mp4';
  const image = 'https://example.org/poster.png';
  const ready = [url, 4, 'video/mp4'];
  for (const [metadata, serverStatus, expected] of [
    [[null, image, null, image, [[null], ready], [90, 0]], 3, 'completed'],
    [[[[url, 4, 'video/mp4']]], 3, 'completed'],
    [[null, image, null, image, [[]], [90, 0]], 3, 'in_progress'],
    [[null, null, null, null, [['']], [90]], 3, 'in_progress'],
    [[[url]], 3, 'in_progress'],
    [[null, null, null, null, [ready]], 2, 'in_progress'],
  ]) {
    reset();
    const artifact = ['video-id-12345', 'Video', 3, null, serverStatus];
    artifact[8] = metadata;
    installFetch(request => {
      if (request.endsWith('/')) return tokenResponse();
      const method = new URL(request).searchParams.get('rpcids');
      return rpcResponse(method, method === __testing.RPCMethod.LIST_ARTIFACTS ? [[artifact]] : [artifact]);
    });
    const created = await generateVideo('notebook-id-12345', ['source-id-12345']);
    const listed = await listArtifactStatuses('notebook-id-12345');
    assert.equal(created.status, expected);
    assert.equal(listed.get(artifact[0]).status, expected);
  }
});

test('source ingestion only reports a known explicit status', async () => {
  const statusBlocks = [undefined, null, [], [null], {}, [null, '2'], [null, 99], [null, 1], [null, 2], [null, 3], [null, 5]];
  const rows = statusBlocks.map((block, index) => [[`source-id-${index}-12345`], 'Title', null, block]);
  installFetch(url => url.endsWith('/') ? tokenResponse()
    : rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [[null, rows]]));
  assert.deepEqual((await listSources('notebook-id-12345')).map(source => source.status),
    [0, 0, 0, 0, 0, 0, 0, SourceStatus.PROCESSING, SourceStatus.READY, SourceStatus.ERROR, SourceStatus.PREPARING]);
});

test('stalled authentication and read bodies have bounded waits without blocking later requests', async () => {
  __testing.setReadTimeout(1);
  installFetch(() => new Promise(() => {}));
  await assert.rejects(fetchTokens(), { code: 'SESSION_UNAVAILABLE' });
  let reads = 0;
  installFetch(url => {
    if (url.endsWith('/')) return tokenResponse();
    reads++;
    return { ...mockResponse(), text: () => new Promise(() => {}) };
  });
  await assert.rejects(listSources('notebook-id-12345'), /failed after 3 attempts/);
  assert.equal(reads, 3);
  installFetch(url => url.endsWith('/') ? tokenResponse() : rpcResponse(__testing.RPCMethod.GET_NOTEBOOK, [[null, []]]));
  assert.deepEqual(await listSources('notebook-id-12345'), []);
});

test('a failed registered upload remains uncertain and never repeats registration or finalization', async () => {
  let registrations = 0;
  let finalizations = 0;
  installFetch(url => {
    if (url === 'https://notebook.google.com/') return tokenResponse();
    if (url.includes('batchexecute')) {
      registrations++;
      return rpcResponse(__testing.RPCMethod.ADD_SOURCE_FILE, [['source-id-12345']]);
    }
    if (url.includes('/upload/_/')) return mockResponse({ headers: { 'x-goog-upload-url': 'https://upload.example/finalize' } });
    finalizations++;
    throw new Error('Connection lost after finalization');
  });
  await assert.rejects(addFileSource('notebook-id-12345', 'paper.pdf', [1, 2, 3]), { code: 'TRANSIENT_MUTATION_UNCERTAIN' });
  assert.equal(registrations, 1);
  assert.equal(finalizations, 1);
});

test('only an explicit artifact rejection for the matching call is conclusive', async () => {
  const id = __testing.RPCMethod.CREATE_ARTIFACT;
  const frame = (code, method = id) => ['wrb.fr', method, null, null, null, code];
  const accepted = ['wrb.fr', id, JSON.stringify([['scheduled-task-1', null, 9, null, 7]])];
  const unknown = 'TRANSIENT_MUTATION_UNCERTAIN';
  for (const [frames, expected] of [
    [[frame([3])], 'RPC_REJECTED'],
    [[frame([13])], unknown], [[frame(null)], unknown], [[frame(['3'])], unknown],
    [[frame([3], 'wrong')], unknown], [[frame([3], 'wrong'), frame(null)], unknown],
    [[frame([8, null, [['UserDisplayableError']]])], 'RATE_LIMITED'],
    [[accepted, frame([3])], 'scheduled'], [[frame([3]), accepted], 'scheduled'],
  ]) {
    const calls = installFetch(url => url.endsWith('/') ? tokenResponse() :
      mockResponse({ body: ")]}'\n" + JSON.stringify(frames) }));
    const result = generateDataTable('notebook-id-12345', ['source-id-12345']);
    if (expected === 'scheduled') assert.equal((await result).taskId, 'scheduled-task-1');
    else await assert.rejects(result, { code: expected, ...(expected === 'RPC_REJECTED' ? { rpcCode: 3 } : {}) });
    assert.equal(calls.filter(c => c.url.includes('batchexecute')).length, 1);
  }
});

test('a registered PDF needs an explicit final acknowledgement, with no private server detail or replay', async () => {
  for (const [status, body, code] of [
    ['final', 'OK', null], ['active', '', 'TRANSIENT_MUTATION_UNCERTAIN'],
    [null, 'OK', 'TRANSIENT_MUTATION_UNCERTAIN'],
    ['final', '  APPLICATION_ERROR;private.example', 'PDF_UPLOAD_REJECTED'],
    ['final', null, 'TRANSIENT_MUTATION_UNCERTAIN'],
  ]) {
    const stages = [];
    const calls = installFetch(url => {
      if (url.endsWith('/')) return tokenResponse();
      if (url.includes('batchexecute')) return rpcResponse(__testing.RPCMethod.ADD_SOURCE_FILE, [['source-id-12345']]);
      if (url.includes('/upload/_/')) return mockResponse({ headers: { 'x-goog-upload-url': 'https://upload.example/finalize' } });
      if (body === null) throw new Error('private.example');
      return mockResponse({ headers: status ? { 'x-goog-upload-status': status } : {}, body });
    });
    const result = addFileSource('notebook-id-12345', 'paper.pdf', [1, 2, 3], 'application/pdf',
      async (id, stage) => stages.push([id, stage]));
    if (!code) assert.equal((await result).id, 'source-id-12345');
    else await assert.rejects(result, error => {
      assert.doesNotMatch(error.message, /private.example/);
      return error.sourceId === 'source-id-12345' && error.code === code && error.uploadStage === 'finalize';
    });
    assert.deepEqual(stages, [['source-id-12345', 'start'], ['source-id-12345', 'finalize']]);
    assert.equal(calls.filter(c => c.options.method === 'POST').length, 3);
  }
});

test('seven supported builders opt into deferred generation without changing the artifact descriptor', async () => {
  const params = [];
  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    params.push(decodeRpcParams(options));
    return rpcResponse(__testing.RPCMethod.CREATE_ARTIFACT, [['scheduled-task-1', null, 1, null, 7]]);
  });
  for (const [generate, position] of [[generateAudio, 6], [generateVideo, 7], [generateReport, 5],
    [generateQuiz, 6], [generateFlashcards, 6], [generateSlideDeck, 6], [generateInfographic, 7]]) {
    const args = ['notebook-id-12345', ['source-id-12345'], ...Array(position - 2).fill(undefined)];
    await generate(...args);
    const scheduled = await generate(...args, { later: true });
    assert.equal(scheduled.taskId, 'scheduled-task-1');
    assert.equal(scheduled.status, 'scheduled');
    assert.equal(params.at(-2).length, 3);
    assert.deepEqual(params.at(-1), [...params.at(-2), null, null, null, [true]], generate.name);
  }
  await assert.rejects(generateAudio('notebook-id-12345', ['source-id-12345'], 'en', 2, 1, null, { later: 'false' }), /timing/);
  assert.equal(params.length, 14);
});

test('quiz types serialize only the excluded codes and compose with language, prompt and later', async () => {
  const params = [];
  installFetch((url, options) => {
    if (url.endsWith('/')) return tokenResponse();
    params.push(decodeRpcParams(options));
    return rpcResponse(__testing.RPCMethod.CREATE_ARTIFACT, [['quiz-task-12345', null, 4, null, 1]]);
  });
  const args = ['notebook-id-12345', ['source-id-12345'], QuizQuantity.MORE, QuizDifficulty.HARD, 'Practice', 'ko'];
  for (let mask = 1; mask <= 15; mask++) {
    const types = [1, 2, 3, 4].filter(code => mask & (1 << (code - 1)));
    const avoid = [1, 2, 3, 4].filter(code => !types.includes(code));
    await generateQuiz(...args, { questionTypes: types.reverse(), later: true });
    const actual = params.at(-1);
    assert.deepEqual(actual[2][9][1].slice(2, 4), ['Practice', 'ko']);
    assert.deepEqual(actual[2][9][1][7], avoid.length ? [3, 3, null, avoid] : [3, 3]);
    assert.deepEqual(actual[6], [true]);
  }
  for (const bad of [[], [1, 1], [0], [5], ['1'], [true], null, 'all']) {
    await assert.rejects(generateQuiz(...args, { questionTypes: bad }), { code: 'INVALID_QUIZ_TYPES' });
  }
  assert.equal(params.length, 15);
});
