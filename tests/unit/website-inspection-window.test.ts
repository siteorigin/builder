/**
 * The app's windows for inspecting a public website for the AI assistant (src/main/website-inspection-window.ts,
 * #3273), with Electron stood in for: each page in a window of its own that is never shown or focused and is destroyed
 * after it, in a session emptied first whose only way out is the public proxy, that refuses what the page may not
 * ask for (and says why when it is the page itself, a redirect to a private address say), and that sends nothing once
 * the inspection is over.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetOwnIntegrations } from '@shared/integrations';

type Filter = (details: { url: string; resourceType: string; method: string }, done: (r: { cancel: boolean }) => void) => void;

const env = vi.hoisted(() => ({
  windows: [] as Array<{
    options: Record<string, unknown>;
    destroyed: boolean;
    steps: string[];
    policy?: string;
    certificates?: (event: { preventDefault(): void }, url: string, list: unknown[], callback: (c?: unknown) => void) => void;
  }>,
  steps: [] as string[],
  filters: new Map<string, Filter>(),
  proxies: [] as Array<{ partition: string; rules: string; bypass: string }>,
  /** Where the stand-in site redirects its page, if anywhere. */
  redirect: '' as string,
  /** How long navigation takes. */
  navigateMs: 1,
  /** The browser's error for the page, as a connection the proxy could not make gives it, if any. */
  navigateError: '' as string,
  /** Whether ending a session's connections fails. */
  drainFails: false
}));

type Listener = (e: unknown, method: string, params: Record<string, unknown>) => void;

/** A JPEG's first bytes, enough for its frame header to say its size. */
function jpeg(width: number, height: number): string {
  const b = Buffer.alloc(32);
  b.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03]);
  b.set([0xff, 0xd9], 30);
  return b.toString('base64');
}

const DESIGN = {
  title: 'Kloof',
  page: { width: 1280, height: 900, revealed: 0 },
  colors: {
    background: '#ffffff',
    text: '#222222',
    primary: '#e4572e',
    accent: null,
    links: null,
    palette: [{ color: '#ffffff', roles: ['page background'] }]
  },
  fonts: { loaded: ['Inter'], body: 'Inter', headings: 'Inter' },
  type: { body: null, headings: {} },
  surfaces: [],
  buttons: []
};

vi.mock('electron', () => {
  class BrowserWindow {
    destroyed = false;
    steps: string[] = [];
    policy?: string;
    certificates?: (event: { preventDefault(): void }, url: string, list: unknown[], callback: (c?: unknown) => void) => void;
    private attached = false;
    private blank = false;
    private messages = new Set<Listener>();
    private partition: string;
    webContents = {
      setAudioMuted: () => undefined,
      setWebRTCIPHandlingPolicy: (p: string) => void (this.policy = p),
      on: (event: string, l: never) => void (event === 'select-client-certificate' && (this.certificates = l)),
      once: () => undefined,
      setWindowOpenHandler: () => undefined,
      loadURL: (url: string) =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            this.steps.push(`load ${url}`);
            this.blank = true;
            resolve();
          }, 2)
        ),
      debugger: {
        attach: () => void (this.attached = true),
        isAttached: () => this.attached,
        detach: () => void (this.attached = false),
        on: (event: string, l: Listener) => void (event === 'message' && this.messages.add(l)),
        removeListener: (_: string, l: Listener) => void this.messages.delete(l),
        sendCommand: async (method: string, params: Record<string, unknown> = {}) => {
          if (!this.blank) throw new Error('no page');
          this.steps.push(method);
          env.steps.push(method);
          const emit = (m: string, p: Record<string, unknown>) => setTimeout(() => this.messages.forEach((l) => l({}, m, p)), 1);
          const ask = (url: string) =>
            new Promise<boolean>((resolve) =>
              env.filters.get(this.partition)!({ url, resourceType: 'mainFrame', method: 'GET' }, (r) => resolve(r.cancel))
            );
          switch (method) {
            case 'Page.getFrameTree':
              return { frameTree: { frame: { id: 'main' } } };
            case 'Page.navigate': {
              await new Promise((r) => setTimeout(r, env.navigateMs));
              if (await ask(String(params.url))) return { errorText: 'net::ERR_BLOCKED_BY_CLIENT' };
              if (env.redirect && (await ask(env.redirect))) return { errorText: 'net::ERR_BLOCKED_BY_CLIENT' };
              if (env.navigateError) return { errorText: env.navigateError };
              emit('Network.requestWillBeSent', { requestId: 'doc', type: 'Document', frameId: 'main', request: { url: params.url } });
              emit('Network.responseReceived', {
                requestId: 'doc',
                type: 'Document',
                frameId: 'main',
                response: { status: 200, url: params.url, mimeType: 'text/html' }
              });
              emit('Network.loadingFinished', { requestId: 'doc' });
              emit('Page.domContentEventFired', {});
              emit('Page.loadEventFired', {});
              return { frameId: 'main' };
            }
            case 'Page.createIsolatedWorld':
              return { executionContextId: 7 };
            case 'Runtime.evaluate':
              return { result: { value: String(params.expression).includes('scrollTo') ? 900 : structuredClone(DESIGN) } };
            case 'Page.captureScreenshot':
              return { data: jpeg(760, 534) };
            default:
              return {};
          }
        }
      }
    };
    constructor(readonly options: { webPreferences: { session: { name: string } } } & Record<string, unknown>) {
      this.partition = options.webPreferences.session.name;
      env.windows.push(this);
    }
    isDestroyed = () => this.destroyed;
    destroy = () => {
      this.steps.push('destroy');
      this.destroyed = true;
    };
  }
  const sessions = new Map<string, unknown>();
  const fromPartition = (name: string) => {
    if (!sessions.has(name))
      sessions.set(name, {
        name,
        setPermissionRequestHandler: () => undefined,
        setPermissionCheckHandler: () => undefined,
        on: () => undefined,
        webRequest: {
          onBeforeRequest: (l: Filter) => {
            env.steps.push(`filter ${name}`);
            env.filters.set(name, l);
          }
        },
        clearData: async () => {
          // Nothing may go out while the lane is emptied.
          env.steps.push(
            `clear data ${name}${env.filters.has(name) ? ` (${(await new Promise<boolean>((r) => env.filters.get(name)!({ url: 'https://kloof.example.org/', resourceType: 'mainFrame', method: 'GET' }, (v) => r(v.cancel)))) ? 'quiet' : 'open'})` : ''}`
          );
        },
        setProxy: async (c: { proxyRules: string; proxyBypassRules: string }) => {
          env.steps.push('setProxy');
          env.proxies.push({ partition: name, rules: c.proxyRules, bypass: c.proxyBypassRules });
        },
        closeAllConnections: async () => {
          env.steps.push(`close connections ${name}`);
          if (env.drainFails) throw new Error('still closing');
        }
      });
    return sessions.get(name);
  };
  return { BrowserWindow, session: { fromPartition } };
});

const { createWebsiteInspector, requestRefusal } = await import('../../src/main/website-inspection-window');

beforeEach(() => {
  env.windows.length = 0;
  env.steps.length = 0;
  env.filters.clear();
  env.proxies.length = 0;
  env.redirect = '';
  env.navigateMs = 1;
  env.navigateError = '';
  env.drainFails = false;
});

/** Whether the partition's filter, as it stands, lets `url` go out. */
const passes = (partition: string, url: string, resourceType = 'image', method = 'GET') =>
  new Promise<boolean>((resolve) => env.filters.get(partition)!({ url, resourceType, method }, (r) => resolve(!r.cancel)));

describe('the website inspection windows', () => {
  it('opens the page in a hidden window of its own, emptied first and routed through the public proxy, and destroys it after', async () => {
    const inspector = createWebsiteInspector();
    const result = await inspector.inspect('https://kloof.example.org/');
    expect(result).toMatchObject({
      ok: true,
      status: 200,
      design: { title: 'Kloof', page: { revealed: 900 } },
      picture: { mediaType: 'image/jpeg', width: 760, height: 534 }
    });
    expect(env.windows).toHaveLength(1);
    const [w] = env.windows;
    expect(w.options).toMatchObject({ show: false, focusable: false, skipTaskbar: true });
    expect(w.options.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, disableDialogs: true });
    expect(w.policy).toBe('disable_non_proxied_udp');
    expect(w.destroyed).toBe(true);
    const partition = 'siteorigin-website-inspection-0';
    // Emptied (with nothing let out meanwhile) and routed before the page is opened; its own filter set only then; its
    // connections ended after.
    const at = (step: string) => {
      const i = env.steps.indexOf(step);
      expect(i, step).toBeGreaterThanOrEqual(0);
      return i;
    };
    expect(at(`clear data ${partition} (quiet)`)).toBeLessThan(at('setProxy'));
    const filters = env.steps.flatMap((step, i) => (step === `filter ${partition}` ? [i] : []));
    expect(filters.filter((i) => i > at('setProxy') && i < at('Page.navigate'))).toHaveLength(1);
    expect(at('setProxy')).toBeLessThan(at('Page.navigate'));
    expect(at(`close connections ${partition}`)).toBeGreaterThan(at('Page.navigate'));
    expect(env.proxies).toEqual([{ partition, rules: expect.stringMatching(/^socks5:\/\/127\.0\.0\.1:\d+$/), bypass: '<-loopback>' }]);
    // Read in a world of its own; and once over, nothing goes out of the session.
    expect(at('Page.createIsolatedWorld')).toBeLessThan(at('Runtime.evaluate'));
    expect(await passes(partition, 'https://kloof.example.org/late.png')).toBe(false);
  });

  it('leaves out the open project’s self-hosted analytics before any build of it remembered them (#3609)', async () => {
    const site = { integrations: { rybbit: { siteId: 'a1b2c3d4e5f6', host: 'https://rybbit.inspect-test.example' } } };
    const script = { url: 'https://rybbit.inspect-test.example/api/script.js', resourceType: 'script', method: 'GET' };
    const config = { url: 'https://rybbit.inspect-test.example/api/site/tracking-config/a1b2c3d4e5f6', resourceType: 'xhr', method: 'GET' };
    expect(requestRefusal(script, 0).cancel).toBe(false);
    try {
      await createWebsiteInspector({ site: () => site }).inspect('https://kloof.example.org/');
      expect(requestRefusal(script, 0).cancel).toBe(true);
      expect(requestRefusal(config, 0).cancel).toBe(true);
      // The rest of that host still loads.
      expect(requestRefusal({ ...script, url: 'https://rybbit.inspect-test.example/logo.png', resourceType: 'image' }, 0).cancel).toBe(
        false
      );
    } finally {
      forgetOwnIntegrations();
    }
  });

  it('takes no picture when the model cannot see one', async () => {
    const result = await createWebsiteInspector().inspect('https://kloof.example.org/', { picture: false });
    expect(result).toMatchObject({ ok: true, picture: null });
    expect(env.steps).not.toContain('Page.captureScreenshot');
  });

  it('refuses a private, local or non-web address without opening a window', async () => {
    const inspector = createWebsiteInspector();
    for (const url of ['file:///etc/hosts', 'http://localhost:3000/', 'http://192.168.1.1/', 'http://[::1]/', 'http://2130706433/']) {
      expect(await inspector.inspect(url), url).toMatchObject({ ok: false, reason: 'blocked' });
    }
    expect(env.windows).toHaveLength(0);
  });

  it('says why when the page redirects to a private address', async () => {
    env.redirect = 'http://169.254.169.254/latest/meta-data/';
    const result = await createWebsiteInspector().inspect('https://kloof.example.org/');
    expect(result).toMatchObject({
      ok: false,
      reason: 'blocked',
      message: expect.stringContaining('169.254.169.254 is on this computer or a private network')
    });
  });

  it('gives each inspection under way a session of its own, and an emptied one to the next', async () => {
    const inspector = createWebsiteInspector();
    await Promise.all([inspector.inspect('https://a.example.org/'), inspector.inspect('https://b.example.org/')]);
    await inspector.inspect('https://c.example.org/');
    expect(env.proxies.map((p) => p.partition)).toEqual([
      'siteorigin-website-inspection-0',
      'siteorigin-website-inspection-1',
      expect.stringMatching(/^siteorigin-website-inspection-[01]$/)
    ]);
    // Two at once, each through a proxy of its own.
    expect(env.proxies[0].rules).not.toBe(env.proxies[1].rules);
    expect(env.steps.filter((s) => s.startsWith('clear data'))).toHaveLength(3);
  });

  it('never gives out again a session whose connections did not end', async () => {
    const inspector = createWebsiteInspector();
    env.drainFails = true;
    await inspector.inspect('https://a.example.org/');
    env.drainFails = false;
    await inspector.inspect('https://b.example.org/');
    await inspector.inspect('https://c.example.org/');
    expect(env.proxies.map((p) => p.partition)).toEqual([
      'siteorigin-website-inspection-0',
      'siteorigin-website-inspection-1',
      'siteorigin-website-inspection-1'
    ]);
  });

  it('gives a site that asks for a client certificate none', async () => {
    await createWebsiteInspector().inspect('https://kloof.example.org/');
    const event = { preventDefault: vi.fn() };
    const callback = vi.fn();
    env.windows[0].certificates!(event, 'https://kloof.example.org/', [{ subjectName: 'The author' }], callback);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(callback).toHaveBeenCalledWith();
  });

  it('opens no page fetch_web_page would not read: one at a port of its own is refused before any window', async () => {
    const result = await createWebsiteInspector().inspect('https://studio.example.org:8443/menu');
    expect(result).toMatchObject({ ok: false, reason: 'blocked', message: expect.stringContaining('port') });
    expect(env.windows).toHaveLength(0);
  });

  it('says the page itself was refused when its address is one inspections never open', async () => {
    const result = await createWebsiteInspector().inspect('https://www.google-analytics.com/');
    expect(result).toMatchObject({ ok: false, reason: 'blocked', message: 'The page’s address is one inspections never open.' });
  });

  it('calls a site the proxy refused nothing of unreachable, never refused', async () => {
    env.navigateError = 'net::ERR_SOCKS_CONNECTION_FAILED';
    expect(await createWebsiteInspector().inspect('https://down.example.org/')).toMatchObject({
      ok: false,
      reason: 'unreachable',
      message: 'The site at down.example.org could not be reached.'
    });
    // The browser's own refusal stays one, whatever the address says.
    env.navigateError = 'net::ERR_BLOCKED_BY_CLIENT';
    expect(await createWebsiteInspector().inspect('https://example.org/ERR_PROXY')).toMatchObject({ ok: false, reason: 'blocked' });
  });

  it('stops an inspection under way when it is called off or the windows are disposed of', async () => {
    env.navigateMs = 200;
    const inspector = createWebsiteInspector();
    const stop = new AbortController();
    const called = inspector.inspect('https://kloof.example.org/', { signal: stop.signal });
    setTimeout(() => stop.abort(), 60);
    expect(await called).toMatchObject({ ok: false, reason: 'stopped' });
    const disposed = inspector.inspect('https://kloof.example.org/');
    setTimeout(() => inspector.dispose(), 60);
    expect(await disposed).toMatchObject({ ok: false, reason: 'stopped' });
    expect(env.windows.every((w) => w.destroyed)).toBe(true);
  });
});

describe('what an inspected page may ask for', () => {
  const at = (url: string, resourceType = 'image', method = 'GET', made = 1) => requestRefusal({ url, resourceType, method }, made);

  it('lets public http(s) reads and its own data and blob files through', () => {
    expect(at('https://cdn.example.net/site.css', 'stylesheet')).toEqual({ cancel: false });
    expect(at('http://kloof.example.org/', 'mainFrame')).toEqual({ cancel: false });
    expect(at('about:blank', 'mainFrame')).toEqual({ cancel: false });
    expect(at('data:image/png;base64,AAAA')).toEqual({ cancel: false });
    expect(at('blob:https://kloof.example.org/1234', 'media')).toEqual({ cancel: false });
    expect(at('https://kloof.example.org/', 'mainFrame', 'HEAD')).toEqual({ cancel: false });
    expect(at('https://kloof.example.org/last.png', 'image', 'GET', 300)).toEqual({ cancel: false });
  });

  it('refuses private hosts, other schemes, frames, sockets, writes, analytics and too many requests', () => {
    expect(at('http://10.0.0.1/admin', 'mainFrame')).toMatchObject({ cancel: true, why: expect.stringContaining('private network') });
    expect(at('http://router.local/x.png')).toMatchObject({ cancel: true, why: expect.stringContaining('private network') });
    expect(at('file:///etc/passwd')).toMatchObject({ cancel: true, why: expect.stringContaining('file:') });
    expect(at('data:text/html,hi', 'mainFrame')).toMatchObject({ cancel: true });
    expect(at('https://www.youtube.com/embed/x', 'subFrame')).toMatchObject({ cancel: true });
    // Not even a frame of the page's own making.
    expect(at('data:text/html,<p>hi', 'subFrame')).toMatchObject({ cancel: true, why: expect.stringContaining('Frames') });
    expect(at('blob:https://kloof.example.org/5678', 'subFrame')).toMatchObject({ cancel: true, why: expect.stringContaining('Frames') });
    expect(at('wss://kloof.example.org/live', 'webSocket')).toMatchObject({ cancel: true });
    // Refused as a socket, whatever its address.
    expect(at('https://kloof.example.org/live', 'webSocket')).toEqual({ cancel: true });
    expect(at('https://kloof.example.org/report', 'cspReport', 'POST')).toEqual({ cancel: true });
    expect(at('https://kloof.example.org/api/contact', 'xhr', 'POST')).toMatchObject({ cancel: true });
    expect(at('https://www.google-analytics.com/g/collect?v=2', 'xhr')).toMatchObject({ cancel: true });
    expect(at('https://kloof.example.org/one-more.png', 'image', 'GET', 301)).toMatchObject({ cancel: true });
  });
});
