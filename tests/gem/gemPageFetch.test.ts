import { afterEach, describe, expect, it, vi } from 'vitest';
import { GemClient } from '../../src/gem/gemClient.js';
import { pageFetch, pageHeaders, type RunInPage } from '../../src/gem/gemPageFetch.js';

const LIST_PAGE = `<html><script>
  data: {'payload': JSON.stringify(postdata), 'csrf_bd_gem_nk': '9ae4d77fdfe0ae1d11a46273f9e093cb'},
</script></html>`;
const LIST_DATA = {
  status: 1, code: 200,
  response: { response: { numFound: 21, start: 0, docs: [
    { b_id: [1], b_bid_number: ['GEM/2026/B/1'], b_category_name: ['Custom Bid for Services - Portal'], final_start_date_sort: ['2026-10-06T10:00:00Z'] },
  ] } },
};

/** Runs the page script here, with the page's own fetch stood in by `pageOwnFetch`. */
function fakePage(pageOwnFetch: (url: string, init: RequestInit) => Promise<Response>): RunInPage {
  return async (script) => {
    vi.stubGlobal('fetch', pageOwnFetch);
    return (0, eval)(script);
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('GeM searched from inside a GeM window', () => {
  it('leaves cookies, the browser’s name and the referring page to the browser itself', () => {
    expect(pageHeaders({ Cookie: 'a=1', 'User-Agent': 'x', Referer: 'y', 'Content-Type': 'text/plain', 'X-Requested-With': 'XMLHttpRequest' }))
      .toEqual({ 'Content-Type': 'text/plain', 'X-Requested-With': 'XMLHttpRequest' });
  });

  it('reads the bid list through the page, sending the page’s cookies and no made-up name', async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const run = fakePage(async (url, init) => {
      seen.push({ url, init });
      return url.endsWith('/all-bids') ? new Response(LIST_PAGE) : new Response(JSON.stringify(LIST_DATA), { headers: { 'Content-Type': 'application/json' } });
    });
    const page = await new GemClient({ fetch: pageFetch(run) }).listBids({ page: 1, bidType: 'service' });
    expect(page.total).toBe(21);
    expect(seen.map((call) => call.init.credentials)).toEqual(['include', 'include']);
    for (const call of seen) expect(Object.keys(call.init.headers as object).map((name) => name.toLowerCase())).not.toContain('user-agent');
    expect(new URLSearchParams(seen[1].init.body as string).get('csrf_bd_gem_nk')).toBe('9ae4d77fdfe0ae1d11a46273f9e093cb');
  });

  it('treats a request the page could not make as a dropped connection and asks again', async () => {
    let calls = 0;
    const run = fakePage(async (url) => {
      calls += 1;
      if (calls === 2) throw new TypeError('Failed to fetch');
      return url.endsWith('/all-bids') ? new Response(LIST_PAGE) : new Response(JSON.stringify(LIST_DATA));
    });
    const page = await new GemClient({ fetch: pageFetch(run), dropRetryDelaysMs: [0], dropCooldown: { pauseMs: 0, requests: 1 } }).listBids({ page: 1, bidType: 'service' });
    expect(page.total).toBe(21);
    expect(calls).toBe(3);
  });

  it('keeps a downloaded file byte for byte', async () => {
    const bytes = new Uint8Array(70_000).map((_, index) => index % 256);
    const run = fakePage(async () => new Response(bytes, { headers: { 'Content-Type': 'application/pdf' } }));
    const file = await new GemClient({ fetch: pageFetch(run) }).fetchFile('https://bidplus.gem.gov.in/showbidDocument/1');
    expect(file.contentType).toBe('application/pdf');
    expect(Buffer.compare(file.body, Buffer.from(bytes))).toBe(0);
  });

  it('stops waiting on the page when the run is cancelled', async () => {
    const controller = new AbortController();
    const fetchInPage = pageFetch(() => new Promise(() => {}));
    const waiting = fetchInPage('https://bidplus.gem.gov.in/all-bids', { signal: controller.signal });
    controller.abort(new Error('Cancelled.'));
    await expect(waiting).rejects.toThrow('Cancelled.');
  });
});
