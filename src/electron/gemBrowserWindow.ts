// A visible window on GeM's bid list, for the "browser window" GeM search
// (Settings > Speed). GemClient's requests run inside this page, with the
// window's own cookies and its normal TenderAssist/Electron name: nothing is
// hidden. Requests to GeM's other file host go through the same browser
// session's network, since the page itself may not read them.

import { BrowserWindow, session } from 'electron';
import { GEM_BID_ORIGIN, isGemFileUrl } from '../gem/gemClient.js';
import { pageFetch, pageHeaders, type PageFetchFailure, type PageFetchResult } from '../gem/gemPageFetch.js';

const PARTITION = 'persist:tenderassist-gem-window';
const START_PAGE = `${GEM_BID_ORIGIN}/all-bids`;

const onGemSite = (raw: string): boolean => {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && (url.hostname === 'gem.gov.in' || url.hostname.endsWith('.gem.gov.in'));
  } catch {
    return false;
  }
};

export class GemBrowserWindow {
  private window: BrowserWindow | undefined;
  private opening: Promise<BrowserWindow> | undefined;
  /** The `fetch` GemClient uses while this window is chosen. */
  readonly fetch: typeof fetch = (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (new URL(url).origin === GEM_BID_ORIGIN) return pageFetch((script) => this.run(script))(input, init);
    return this.sessionFetch(url, init);
  };

  /** Closes the window; the next GeM request opens it again. */
  close(): void {
    if (this.window && !this.window.isDestroyed()) this.window.close();
    this.window = undefined;
    this.opening = undefined;
  }

  private async run(script: string): Promise<PageFetchResult | PageFetchFailure> {
    const window = await this.open();
    return window.webContents.executeJavaScript(script, true) as Promise<PageFetchResult | PageFetchFailure>;
  }

  private sessionFetch(url: string, init: RequestInit = {}): Promise<Response> {
    if (!isGemFileUrl(url)) return Promise.reject(new TypeError('TenderAssist only fetches GeM’s own files in the GeM window.'));
    return session.fromPartition(PARTITION).fetch(url, {
      method: init.method ?? 'GET',
      headers: pageHeaders(init.headers),
      body: init.body ?? undefined,
      signal: init.signal ?? undefined,
      credentials: 'include',
    });
  }

  private open(): Promise<BrowserWindow> {
    this.opening ??= this.ready().finally(() => { this.opening = undefined; });
    return this.opening;
  }

  /** The window, on a GeM bid page and done loading; opened or reloaded if need be. */
  private async ready(): Promise<BrowserWindow> {
    const window = this.window && !this.window.isDestroyed() ? this.window : this.create();
    const contents = window.webContents;
    if (contents.isLoading()) await new Promise<void>((resolve) => contents.once('did-stop-loading', () => resolve()));
    // A first load GeM dropped leaves an error page, from which the page
    // cannot ask GeM; load the bid list again (failing like a dropped request).
    if (!contents.getURL().startsWith(GEM_BID_ORIGIN)) {
      try {
        await window.loadURL(START_PAGE);
      } catch (error) {
        throw new TypeError(`fetch failed: GeM's bid list did not open in the GeM window (${error instanceof Error ? error.message : String(error)})`);
      }
    }
    return window;
  }

  private create(): BrowserWindow {
    const window = new BrowserWindow({
      width: 1100,
      height: 760,
      title: 'TenderAssist – GeM search (automated)',
      show: true,
      webPreferences: {
        partition: PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });
    // GeM's page title would replace ours; keep saying what this window is.
    window.on('page-title-updated', (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => { if (!onGemSite(url)) event.preventDefault(); });
    window.on('closed', () => { if (this.window === window) this.window = undefined; });
    this.window = window;
    return window;
  }
}
