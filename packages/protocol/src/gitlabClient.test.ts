import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  GitlabApiError,
  gitlabFetch,
  getIssue,
  getIssueImages,
  listIssueNotes,
  listAssignedOpenIssues,
  listMergeRequestsForBranch,
  addSpentTime,
  addIssueNote,
  MAX_TOTAL_IMAGE_BYTES,
  resolveIssueUploadUrl,
  type IssueImageWarning,
} from './gitlabClient.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('gitlabFetch', () => {
  it('sends the Private-Token header and returns the response on success', async () => {
    let capturedHeaders: HeadersInit | undefined;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      capturedHeaders = init?.headers;
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const response = await gitlabFetch('https://gitlab.example.com/api/v4/user', 'tok');

    assert.equal(await response.text(), 'ok');
    assert.deepEqual(capturedHeaders, { 'Private-Token': 'tok' });
  });

  it('merges extra init headers alongside Private-Token', async () => {
    let capturedHeaders: HeadersInit | undefined;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      capturedHeaders = init?.headers;
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    await gitlabFetch('https://gitlab.example.com/api/v4/user', 'tok', { headers: { 'Content-Type': 'application/json' } });

    assert.deepEqual(capturedHeaders, { 'Private-Token': 'tok', 'Content-Type': 'application/json' });
  });

  it('throws a GitlabApiError carrying status/url/body on a non-ok response', async () => {
    globalThis.fetch = (async () => new Response('nope', { status: 403 })) as typeof fetch;

    await assert.rejects(
      () => gitlabFetch('https://gitlab.example.com/api/v4/user', 'tok'),
      (error: unknown) => {
        assert.ok(error instanceof GitlabApiError);
        assert.equal(error.status, 403);
        assert.equal(error.url, 'https://gitlab.example.com/api/v4/user');
        assert.equal(error.body, 'nope');
        assert.match(error.message, /GitLab API returned 403/);
        return true;
      },
    );
  });

  describe('retry of a read', () => {
    const URL_ = 'https://gitlab.example.com/api/v4/user';
    const noWait = () => {
      const waits: number[] = [];

      return { waits, sleep: async (ms: number) => void waits.push(ms) };
    };
    const scripted = (steps: Array<() => Response | Error>) => {
      const calls: RequestInit[] = [];
      globalThis.fetch = (async (_url: string, init?: RequestInit) => {
        calls.push(init ?? {});
        const step = steps[Math.min(calls.length - 1, steps.length - 1)]();
        if (step instanceof Error) throw step;

        return step;
      }) as typeof fetch;

      return calls;
    };

    it('a 503 then a 200 returns the 200 after exactly 2 calls, waiting 1 s', async () => {
      const calls = scripted([() => new Response('busy', { status: 503 }), () => new Response('ok', { status: 200 })]);
      const { waits, sleep } = noWait();

      const response = await gitlabFetch(URL_, 'tok', {}, 30_000, { sleep });

      assert.equal(await response.text(), 'ok');
      assert.equal(calls.length, 2);
      assert.deepEqual(waits, [1000]);
    });

    it('retries on 429, 502 and 504 too', async () => {
      for (const status of [429, 502, 504]) {
        const calls = scripted([() => new Response('', { status }), () => new Response('ok', { status: 200 })]);
        await gitlabFetch(URL_, 'tok', {}, 30_000, { sleep: noWait().sleep });
        assert.equal(calls.length, 2, `status ${status}`);
      }
    });

    it('a 429 with Retry-After: 2 waits 2 s', async () => {
      scripted([() => new Response('slow down', { status: 429, headers: { 'Retry-After': '2' } }), () => new Response('ok', { status: 200 })]);
      const { waits, sleep } = noWait();

      await gitlabFetch(URL_, 'tok', {}, 30_000, { sleep });

      assert.deepEqual(waits, [2000]);
    });

    it('caps the Retry-After wait at 10 s and ignores one that is not a number of seconds', async () => {
      scripted([() => new Response('', { status: 429, headers: { 'Retry-After': '600' } }), () => new Response('ok')]);
      const long = noWait();
      await gitlabFetch(URL_, 'tok', {}, 30_000, { sleep: long.sleep });
      assert.deepEqual(long.waits, [10_000]);

      scripted([() => new Response('', { status: 503, headers: { 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' } }), () => new Response('ok')]);
      const date = noWait();
      await gitlabFetch(URL_, 'tok', {}, 30_000, { sleep: date.sleep });
      assert.deepEqual(date.waits, [1000]);
    });

    it('two 503s in a row throw a GitlabApiError with status 503 (one retry only)', async () => {
      const calls = scripted([() => new Response('down', { status: 503 })]);

      await assert.rejects(
        () => gitlabFetch(URL_, 'tok', {}, 30_000, { sleep: noWait().sleep }),
        (error: unknown) => {
          assert.ok(error instanceof GitlabApiError);
          assert.equal(error.status, 503);
          return true;
        },
      );
      assert.equal(calls.length, 2);
    });

    it('does not retry a 404', async () => {
      const calls = scripted([() => new Response('nope', { status: 404 })]);
      const { waits, sleep } = noWait();

      await assert.rejects(() => gitlabFetch(URL_, 'tok', {}, 30_000, { sleep }), GitlabApiError);
      assert.equal(calls.length, 1);
      assert.deepEqual(waits, []);
    });

    it('does not retry a POST (a repeated write could be applied twice)', async () => {
      const calls = scripted([() => new Response('down', { status: 503 })]);
      const { waits, sleep } = noWait();

      await assert.rejects(() => gitlabFetch(URL_, 'tok', { method: 'POST' }, 30_000, { sleep }), GitlabApiError);
      assert.equal(calls.length, 1);
      assert.deepEqual(waits, []);
    });

    it('retries a network error (TypeError) once and returns what the second attempt gets', async () => {
      const calls = scripted([() => new TypeError('fetch failed'), () => new Response('ok', { status: 200 })]);

      const response = await gitlabFetch(URL_, 'tok', {}, 30_000, { sleep: noWait().sleep });

      assert.equal(await response.text(), 'ok');
      assert.equal(calls.length, 2);
    });

    it('rethrows a second network error, and never retries a timeout', async () => {
      const calls = scripted([() => new TypeError('fetch failed')]);
      await assert.rejects(() => gitlabFetch(URL_, 'tok', {}, 30_000, { sleep: noWait().sleep }), TypeError);
      assert.equal(calls.length, 2);

      const timeout = scripted([() => new DOMException('timed out', 'TimeoutError')]);
      await assert.rejects(() => gitlabFetch(URL_, 'tok', {}, 30_000, { sleep: noWait().sleep }), /timed out/);
      assert.equal(timeout.length, 1);
    });

    it('gives each attempt its own timeout signal', async () => {
      const calls = scripted([() => new Response('', { status: 503 }), () => new Response('ok')]);

      await gitlabFetch(URL_, 'tok', {}, 30_000, { sleep: noWait().sleep });

      assert.ok(calls[0].signal && calls[1].signal);
      assert.notEqual(calls[0].signal, calls[1].signal);
    });
  });
});

describe('getIssue', () => {
  it('fetches a single issue by project id and iid', async () => {
    let capturedUrl: string | undefined;
    globalThis.fetch = (async (url: string) => {
      capturedUrl = url;
      return Response.json({ id: 1, iid: 2, project_id: 3, title: 't', description: null });
    }) as typeof fetch;

    const issue = await getIssue('https://gitlab.example.com/api/v4', 'tok', 173, 628);

    assert.equal(capturedUrl, 'https://gitlab.example.com/api/v4/projects/173/issues/628');
    assert.equal(issue.iid, 2);
  });
});

describe('listIssueNotes', () => {
  const API_URL = 'https://gitlab.example.com/api/v4';

  it('walks every page, oldest first, and leaves system notes and empty ones out', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      const second = url.includes('page=2');
      const body = second
        ? [{ id: 3, body: 'second page', system: false, created_at: '2026-10-03T00:00:00Z', author: { name: 'B' } }]
        : [
            { id: 1, body: 'first', system: false, created_at: '2026-10-01T00:00:00Z', author: { name: 'A' } },
            { id: 2, body: 'changed the description', system: true, created_at: '2026-10-02T00:00:00Z' },
            { id: 4, body: '   ', system: false, created_at: '2026-10-02T01:00:00Z' },
          ];

      return new Response(JSON.stringify(body), { status: 200, headers: second ? {} : { 'x-next-page': '2' } });
    }) as typeof fetch;

    const notes = await listIssueNotes(API_URL, 'tok', 173, 628);

    assert.deepEqual(notes.map((note) => note.body), ['first', 'second page']);
    assert.ok(urls[0].startsWith(`${API_URL}/projects/173/issues/628/notes?`));
    assert.match(urls[0], /sort=asc/);
    assert.equal(urls.length, 2);
  });

  it('tolerates a reply that is not a list', async () => {
    globalThis.fetch = (async () => Response.json({ message: 'odd' })) as typeof fetch;

    assert.deepEqual(await listIssueNotes(API_URL, 'tok', 1, 2), []);
  });
});

describe('listAssignedOpenIssues', () => {
  it('without an assigneeId, uses scope=assigned_to_me (sync\'s shape)', async () => {
    let capturedUrl: string | undefined;
    globalThis.fetch = (async (url: string) => {
      capturedUrl = url;
      return Response.json([]);
    }) as typeof fetch;

    await listAssignedOpenIssues('https://gitlab.example.com/api/v4', 'tok');

    assert.equal(capturedUrl, 'https://gitlab.example.com/api/v4/issues?scope=assigned_to_me&state=opened&per_page=100&page=1');
  });

  it('with an assigneeId, uses scope=all + assignee_id (reports\' shape)', async () => {
    let capturedUrl: string | undefined;
    globalThis.fetch = (async (url: string) => {
      capturedUrl = url;
      return Response.json([]);
    }) as typeof fetch;

    await listAssignedOpenIssues('https://gitlab.example.com/api/v4', 'tok', { assigneeId: 42 });

    assert.equal(capturedUrl, 'https://gitlab.example.com/api/v4/issues?assignee_id=42&scope=all&state=opened&per_page=100&page=1');
  });
});

describe('listAssignedOpenIssues pagination', () => {
  const issue = (iid: number) => ({ id: iid, iid, project_id: 1, title: `t${iid}`, description: null });

  it('follows X-Next-Page until GitLab says there is no next page, and returns every issue', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      const page = Number(new URL(url).searchParams.get('page'));

      return new Response(JSON.stringify([issue(page * 2 - 1), issue(page * 2)]), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-next-page': page < 3 ? String(page + 1) : '' },
      });
    }) as typeof fetch;

    const issues = await listAssignedOpenIssues('https://gitlab.example.com/api/v4', 'tok');

    assert.deepEqual(issues.map((entry) => entry.iid), [1, 2, 3, 4, 5, 6]);
    assert.equal(urls.length, 3);
    assert.ok(urls.every((url) => url.includes('per_page=100')));
  });

  it('returns all 150 issues spread over 2 pages', async () => {
    globalThis.fetch = (async (url: string) => {
      const page = Number(new URL(url).searchParams.get('page'));
      const count = page === 1 ? 100 : 50;
      const items = Array.from({ length: count }, (_, i) => issue((page - 1) * 100 + i + 1));

      return new Response(JSON.stringify(items), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-next-page': page === 1 ? '2' : '' },
      });
    }) as typeof fetch;

    const issues = await listAssignedOpenIssues('https://gitlab.example.com/api/v4', 'tok');

    assert.equal(issues.length, 150);
    assert.equal(issues[149].iid, 150);
  });

  it('makes a single request when the response names no next page', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;

      return Response.json([issue(1)]);
    }) as typeof fetch;

    assert.equal((await listAssignedOpenIssues('https://gitlab.example.com/api/v4', 'tok')).length, 1);
    assert.equal(calls, 1);
  });

  it('stops after a fixed number of pages even if GitLab never reports the last one', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;

      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json', 'x-next-page': '2' } });
    }) as typeof fetch;

    await listAssignedOpenIssues('https://gitlab.example.com/api/v4', 'tok');

    assert.equal(calls, 20);
  });
});

describe('listMergeRequestsForBranch', () => {
  it('queries by source_branch, with no state filter', async () => {
    let capturedUrl: string | undefined;
    globalThis.fetch = (async (url: string) => {
      capturedUrl = url;
      return Response.json([{ iid: 42, title: 't', state: 'opened', web_url: 'https://gitlab.example.com/x/-/merge_requests/42', pipeline: { status: 'failed' } }]);
    }) as typeof fetch;

    const mrs = await listMergeRequestsForBranch('https://gitlab.example.com/api/v4', 'tok', 173, 'task/173-6');

    assert.equal(capturedUrl, 'https://gitlab.example.com/api/v4/projects/173/merge_requests?source_branch=task%2F173-6&order_by=updated_at');
    assert.equal(mrs[0].iid, 42);
    assert.equal(mrs[0].pipeline?.status, 'failed');
  });
});

describe('addSpentTime', () => {
  it('posts to add_spent_time with the duration as a query param, not time_estimate', async () => {
    let capturedUrl: string | undefined;
    let capturedMethod: string | undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedMethod = init?.method;
      return new Response('', { status: 200 });
    }) as typeof fetch;

    await addSpentTime('https://gitlab.example.com/api/v4', 'tok', 173, 628, '2h30m');

    assert.equal(capturedUrl, 'https://gitlab.example.com/api/v4/projects/173/issues/628/add_spent_time?duration=2h30m');
    assert.equal(capturedMethod, 'POST');
  });
});

describe('addIssueNote', () => {
  it('posts the body as JSON to the issue notes endpoint', async () => {
    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return new Response('{}', { status: 201 });
    }) as typeof fetch;

    await addIssueNote('https://gitlab.example.com/api/v4', 'tok', 'group/proj', 628, 'ветка x');

    assert.equal(capturedUrl, 'https://gitlab.example.com/api/v4/projects/group%2Fproj/issues/628/notes');
    assert.equal(capturedInit?.method, 'POST');
    assert.deepEqual(JSON.parse(String(capturedInit?.body)), { body: 'ветка x' });
  });
});

describe('getIssueImages', () => {
  const API_URL = 'https://gitlab.example.com/api/v4';
  const PNG_BYTES = new Uint8Array([1, 2, 3, 4]);

  it('returns nothing when the description has no image references', async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      throw new Error('should not be called');
    }) as typeof fetch;

    const images = await getIssueImages(API_URL, 'tok', 'no images here');

    assert.deepEqual(images, []);
    assert.equal(called, false);
  });

  it('downloads a relative /uploads/ image from the instance root with the private-token header', async () => {
    let capturedUrl: string | undefined;
    let capturedHeaders: HeadersInit | undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedHeaders = init?.headers;
      return new Response(PNG_BYTES, { status: 200 });
    }) as typeof fetch;

    const images = await getIssueImages(API_URL, 'tok', '![shot](/uploads/abc/shot.png)');

    assert.equal(capturedUrl, 'https://gitlab.example.com/uploads/abc/shot.png');
    assert.deepEqual(capturedHeaders, { 'Private-Token': 'tok' });
    assert.deepEqual(images, [{ relPath: 'issue-images/shot.png', base64: Buffer.from(PNG_BYTES).toString('base64') }]);
  });

  it('downloads an absolute image URL on the same GitLab instance', async () => {
    let capturedUrl: string | undefined;
    globalThis.fetch = (async (url: string) => {
      capturedUrl = url;
      return new Response(PNG_BYTES, { status: 200 });
    }) as typeof fetch;

    const images = await getIssueImages(API_URL, 'tok', '![shot](https://gitlab.example.com/uploads/def/shot.png)');

    assert.equal(capturedUrl, 'https://gitlab.example.com/uploads/def/shot.png');
    assert.deepEqual(images.map((i) => i.relPath), ['issue-images/shot.png']);
  });

  it('skips an image hosted on a different origin', async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      throw new Error('should not be called');
    }) as typeof fetch;

    const images = await getIssueImages(API_URL, 'tok', '![external](https://evil.example/tracker.png)');

    assert.deepEqual(images, []);
    assert.equal(called, false);
  });

  it('de-duplicates two images that would otherwise share a filename', async () => {
    globalThis.fetch = (async () => new Response(PNG_BYTES, { status: 200 })) as typeof fetch;

    const images = await getIssueImages(API_URL, 'tok', '![a](/uploads/aaa/shot.png) ![b](/uploads/bbb/shot.png)');

    assert.deepEqual(images.map((i) => i.relPath), ['issue-images/shot.png', 'issue-images/1-shot.png']);
  });

  it('reports an http warning and continues when one download returns a bad status', async () => {
    globalThis.fetch = (async (url: string) =>
      url.includes('/bad/') ? new Response('nope', { status: 404 }) : new Response(PNG_BYTES, { status: 200 })) as typeof fetch;
    const warnings: IssueImageWarning[] = [];

    const images = await getIssueImages(API_URL, 'tok', '![a](/uploads/bad/a.png) ![b](/uploads/ok/b.png)', {
      onWarn: (warning) => warnings.push(warning),
    });

    assert.deepEqual(images.map((i) => i.relPath), ['issue-images/b.png']);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].kind, 'http');
    assert.equal(warnings[0].url, 'https://gitlab.example.com/uploads/bad/a.png');
    assert.equal(warnings[0].status, 404);
    assert.ok(warnings[0].error instanceof GitlabApiError);
  });

  it('reports a network warning when fetch itself throws', async () => {
    const failure = new TypeError('fetch failed');
    globalThis.fetch = (async () => {
      throw failure;
    }) as typeof fetch;
    const warnings: IssueImageWarning[] = [];

    const images = await getIssueImages(API_URL, 'tok', '![a](/uploads/x/a.png)', { onWarn: (w) => warnings.push(w) });

    assert.deepEqual(images, []);
    assert.deepEqual(warnings, [{ kind: 'network', url: 'https://gitlab.example.com/uploads/x/a.png', error: failure }]);
  });

  it('stops with a limit warning once the total size cap is exceeded', async () => {
    const half = new Uint8Array(MAX_TOTAL_IMAGE_BYTES / 2 + 1);
    globalThis.fetch = (async () => new Response(half, { status: 200 })) as typeof fetch;
    const warnings: IssueImageWarning[] = [];

    const images = await getIssueImages(API_URL, 'tok', '![a](/uploads/1/a.png) ![b](/uploads/2/b.png) ![c](/uploads/3/c.png)', {
      onWarn: (w) => warnings.push(w),
    });

    assert.deepEqual(images.map((i) => i.relPath), ['issue-images/a.png']);
    assert.deepEqual(warnings, [{ kind: 'limit' }]);
  });

  it('never sends the token to a look-alike host or one with the instance as userinfo, and fetches nothing for them', async () => {
    const fetched: string[] = [];

    globalThis.fetch = (async (url: string) => {
      fetched.push(String(url));

      return new Response(PNG_BYTES);
    }) as typeof fetch;

    const images = await getIssueImages(
      API_URL,
      'tok',
      '![a](https://gitlab.example.com.evil.net/uploads/a.png) ![b](https://gitlab.example.com@evil.net/uploads/b.png) ![c](/uploads/../api/v4/user)',
    );

    assert.deepEqual(images, []);
    assert.deepEqual(fetched, []);
  });

  it('does not follow a redirect (it would carry the private token along) and skips that image', async () => {
    const calls: { url: string; redirect?: RequestRedirect }[] = [];

    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), redirect: init?.redirect });

      return new Response(null, { status: 302, headers: { Location: 'https://evil.net/steal' } });
    }) as typeof fetch;

    const warnings: IssueImageWarning[] = [];
    const images = await getIssueImages(API_URL, 'tok', '![a](/uploads/abc/shot.png)', { onWarn: (w) => warnings.push(w) });

    assert.deepEqual(images, []);
    assert.deepEqual(calls, [{ url: 'https://gitlab.example.com/uploads/abc/shot.png', redirect: 'manual' }]);
    assert.equal(warnings[0]?.kind, 'http');
  });

  it('does not throw on a failed download when no onWarn is given', async () => {
    globalThis.fetch = (async () => new Response('nope', { status: 500 })) as typeof fetch;

    assert.deepEqual(await getIssueImages(API_URL, 'tok', '![a](/uploads/x/a.png)'), []);
  });
});

describe('getIssueImages size budget while downloading', () => {
  const API_URL = 'https://gitlab.example.com/api/v4';

  it('cancels a body whose Content-Length exceeds the budget without reading it', async () => {
    let pulled = false;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          pulled = true;
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    globalThis.fetch = (async () =>
      new Response(body, { status: 200, headers: { 'Content-Length': String(MAX_TOTAL_IMAGE_BYTES + 1) } })) as typeof fetch;
    const warnings: IssueImageWarning[] = [];

    const images = await getIssueImages(API_URL, 'tok', '![a](/uploads/1/a.png)', { onWarn: (w) => warnings.push(w) });

    assert.deepEqual(images, []);
    assert.deepEqual(warnings, [{ kind: 'limit' }]);
    assert.equal(pulled, false);
    assert.equal(cancelled, true);
  });

  it('aborts a streamed body with no length part-way through once it goes over the budget', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          sent += chunk.byteLength;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    globalThis.fetch = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const warnings: IssueImageWarning[] = [];

    const images = await getIssueImages(API_URL, 'tok', '![a](/uploads/1/a.png)', { onWarn: (w) => warnings.push(w) });

    assert.deepEqual(images, []);
    assert.deepEqual(warnings, [{ kind: 'limit' }]);
    assert.equal(cancelled, true);
    assert.ok(sent <= MAX_TOTAL_IMAGE_BYTES + 2 * chunk.byteLength, `read ${sent} bytes`);
  });

  it('still reports the limit when cancelling an over-length body fails', async () => {
    const body = new ReadableStream<Uint8Array>(
      {
        cancel() {
          throw new Error('cancel failed');
        },
      },
      { highWaterMark: 0 },
    );
    globalThis.fetch = (async () =>
      new Response(body, { status: 200, headers: { 'Content-Length': String(MAX_TOTAL_IMAGE_BYTES + 1) } })) as typeof fetch;
    const warnings: IssueImageWarning[] = [];

    const images = await getIssueImages(API_URL, 'tok', '![a](/uploads/1/a.png)', { onWarn: (w) => warnings.push(w) });

    assert.deepEqual(images, []);
    assert.deepEqual(warnings, [{ kind: 'limit' }]);
  });

  it('still reports the limit when cancelling a streamed body fails', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          controller.enqueue(chunk);
        },
        cancel() {
          throw new Error('cancel failed');
        },
      },
      { highWaterMark: 0 },
    );
    globalThis.fetch = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const warnings: IssueImageWarning[] = [];

    const images = await getIssueImages(API_URL, 'tok', '![a](/uploads/1/a.png)', { onWarn: (w) => warnings.push(w) });

    assert.deepEqual(images, []);
    assert.deepEqual(warnings, [{ kind: 'limit' }]);
  });

  it('treats a response with no body as an empty image', async () => {
    globalThis.fetch = (async () => new Response(null, { status: 200 })) as typeof fetch;

    const images = await getIssueImages(API_URL, 'tok', '![a](/uploads/1/a.png)');

    assert.deepEqual(images, [{ relPath: 'issue-images/a.png', base64: '' }]);
  });

  it('returns a chunked body within the budget byte-identical', async () => {
    const parts = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5]), new Uint8Array([6])];
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            parts.forEach((part) => controller.enqueue(part));
            controller.close();
          },
        }),
        { status: 200 },
      )) as typeof fetch;

    const images = await getIssueImages(API_URL, 'tok', '![a](/uploads/1/a.png)');

    assert.deepEqual(images, [{ relPath: 'issue-images/a.png', base64: Buffer.from([1, 2, 3, 4, 5, 6]).toString('base64') }]);
  });
});

describe('getIssueImages via the project uploads API', () => {
  const API_URL = 'https://gitlab.example.com/api/v4';
  const PNG_BYTES = new Uint8Array([1, 2, 3, 4]);

  it('fetches /projects/:id/uploads/:secret/:file when the project is known', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      return new Response(PNG_BYTES, { status: 200 });
    }) as typeof fetch;

    const images = await getIssueImages(API_URL, 'tok', '![shot](/uploads/abc/shot.png)', { projectId: 402 });

    assert.deepEqual(urls, [`${API_URL}/projects/402/uploads/abc/shot.png`]);
    assert.deepEqual(images.map((i) => i.relPath), ['issue-images/shot.png']);
  });

  it('falls back to the web path when the API route is missing (older GitLab)', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      return url.includes('/api/v4/') ? new Response('nope', { status: 404 }) : new Response(PNG_BYTES, { status: 200 });
    }) as typeof fetch;

    const images = await getIssueImages(API_URL, 'tok', '![shot](/uploads/abc/shot.png)', { projectId: 402 });

    assert.deepEqual(urls, [`${API_URL}/projects/402/uploads/abc/shot.png`, 'https://gitlab.example.com/uploads/abc/shot.png']);
    assert.equal(images.length, 1);
  });

  it('reports the web path as the failing url when both attempts fail', async () => {
    globalThis.fetch = (async () => new Response('redirected', { status: 302 })) as typeof fetch;
    const warnings: IssueImageWarning[] = [];

    await getIssueImages(API_URL, 'tok', '![shot](/uploads/abc/shot.png)', { projectId: 402, onWarn: (w) => warnings.push(w) });

    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].url, 'https://gitlab.example.com/uploads/abc/shot.png');
    assert.equal(warnings[0].status, 302);
  });
});

describe('resolveIssueUploadUrl', () => {
  const root = 'https://gitlab.example.com';

  it('resolves a relative /uploads/ ref against the instance root', () => {
    assert.equal(resolveIssueUploadUrl(root, '/uploads/abc/shot.png'), 'https://gitlab.example.com/uploads/abc/shot.png');
  });

  it('keeps an instance installed under a sub-path', () => {
    assert.equal(
      resolveIssueUploadUrl('https://example.com/gitlab', '/uploads/abc/shot.png'),
      'https://example.com/gitlab/uploads/abc/shot.png',
    );
    assert.equal(resolveIssueUploadUrl('https://example.com/gitlab', 'https://example.com/uploads/abc/shot.png'), null);
  });

  it('accepts an absolute upload URL on the same origin', () => {
    assert.equal(resolveIssueUploadUrl(root, 'https://gitlab.example.com/uploads/def/shot.png'), 'https://gitlab.example.com/uploads/def/shot.png');
  });

  it('rejects look-alike hosts, userinfo and other origins', () => {
    for (const ref of [
      'https://gitlab.example.com.evil.net/uploads/a.png',
      'https://gitlab.example.com@evil.net/uploads/a.png',
      'https://user:pass@gitlab.example.com/uploads/a.png',
      'http://gitlab.example.com/uploads/a.png',
      'https://gitlab.example.com:8443/uploads/a.png',
      '//evil.net/uploads/a.png',
      'https://evil.example/uploads/a.png',
    ]) {
      assert.equal(resolveIssueUploadUrl(root, ref), null, ref);
    }
  });

  it('rejects paths outside /uploads/, including ones that only normalize there', () => {
    for (const ref of ['/api/v4/user', 'https://gitlab.example.com/a.png', '/uploads/../api/v4/user', '/uploadsx/a.png', 'uploads/a.png', 'not a url']) {
      assert.equal(resolveIssueUploadUrl(root, ref), null, ref);
    }
  });
});
