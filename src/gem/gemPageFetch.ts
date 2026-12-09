// Lets GemClient ask GeM from inside an open GeM page (the "browser window"
// GeM search, chosen in Settings > Speed), instead of over plain HTTPS. The
// page's own browser sends the request with its own cookies and its own
// name: nothing is hidden or made up. Electron-free, so it can be tested;
// src/electron/gemBrowserWindow.ts runs it in a real window.

/** What the page sends back for one request. */
export interface PageFetchResult {
  ok: true;
  status: number;
  url: string;
  contentType: string;
  /** The body, base64. */
  body: string;
}

export interface PageFetchFailure {
  ok: false;
  message: string;
}

/** Runs a script in the GeM page and returns what it evaluates to. */
export type RunInPage = (script: string) => Promise<PageFetchResult | PageFetchFailure>;

/**
 * Headers the browser sets itself (cookies, its own name, the page it is on);
 * a page cannot set them, so they are left to the browser.
 */
const BROWSER_OWN_HEADERS = new Set(['cookie', 'user-agent', 'referer']);

export function pageHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries((headers ?? {}) as Record<string, string>)) {
    if (!BROWSER_OWN_HEADERS.has(name.toLowerCase())) result[name] = value;
  }
  return result;
}

/** The script that asks GeM from the page and hands back the answer. */
export function pageFetchScript(url: string, init: { method: string; headers: Record<string, string>; body?: string }): string {
  const args = JSON.stringify({ url, method: init.method, headers: init.headers, body: init.body ?? null });
  return `(async () => {
  const a = ${args};
  try {
    const r = await fetch(a.url, { method: a.method, headers: a.headers, body: a.body, credentials: 'include', redirect: 'follow' });
    const bytes = new Uint8Array(await r.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { ok: true, status: r.status, url: r.url, contentType: r.headers.get('content-type') || '', body: btoa(binary) };
  } catch (error) {
    return { ok: false, message: String(error && error.message || error) };
  }
})()`;
}

/**
 * A `fetch` for GemClient that asks from inside the GeM page. A request the
 * page could not make (a dropped connection) fails like fetch does, as a
 * TypeError, so GemClient's drop-retry still works. Cancelling or the
 * client's time limit stops the wait.
 */
export function pageFetch(runInPage: RunInPage): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const signal = init.signal ?? undefined;
    if (signal?.aborted) throw signal.reason;
    const script = pageFetchScript(url, {
      method: init.method ?? 'GET',
      headers: pageHeaders(init.headers),
      body: typeof init.body === 'string' ? init.body : undefined,
    });
    const answer = await new Promise<PageFetchResult | PageFetchFailure>((resolve, reject) => {
      const stop = () => reject(signal?.reason);
      signal?.addEventListener('abort', stop, { once: true });
      runInPage(script).then(resolve, reject).finally(() => signal?.removeEventListener('abort', stop));
    });
    if (!answer.ok) throw new TypeError(`fetch failed in the GeM window (${answer.message})`);
    const body = Buffer.from(answer.body, 'base64');
    const noBody = answer.status === 204 || answer.status === 304;
    const response = new Response(noBody ? null : body, { status: answer.status, headers: { 'Content-Type': answer.contentType } });
    Object.defineProperty(response, 'url', { value: answer.url || url });
    return response;
  }) as typeof fetch;
}
