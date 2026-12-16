import { afterEach, expect, it, vi } from 'vitest';
import { shootKeptPage } from '../../src/main/kept-page-shot';
import type { CdpPage } from '../../src/main/review-shot';

afterEach(() => {
  vi.useRealTimers();
});

const url = 'http://localhost:8000/';
const frame = { pageId: 'home', route: '/', width: 1, height: 1, scale: 1, dpr: 1, scheme: 'light' as const };
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function camera() {
  vi.useFakeTimers();
  let emit!: Parameters<CdpPage['listen']>[0];
  const stop = vi.fn();
  const pictures: number[] = [];
  const start = Date.now();
  const page: CdpPage = {
    listen(fn) {
      emit = fn;
      return stop;
    },
    async send(method, params) {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.navigate') {
        const main = { type: 'Document', requestId: '1', frameId: 'main' };
        emit('Network.requestWillBeSent', main);
        emit('Network.responseReceived', { ...main, response: { status: 200, url } });
        emit('Network.loadingFinished', main);
        emit('Page.loadEventFired', {});
        return {};
      }
      if (method === 'Runtime.evaluate') {
        if (String(params?.expression).includes('__siteoriginBridge')) {
          // Finishing this step 17 ms into the quiet window doesn't move its start.
          await new Promise((resolve) => setTimeout(resolve, 17));
          return { result: { value: true } };
        }
        return { result: { value: { path: '/', top: true, broken: 0, fonts: 'loaded', failed: false, fontErrors: false } } };
      }
      if (method === 'Page.captureScreenshot') {
        pictures.push(Date.now() - start);
        return { data: pixel };
      }
    }
  };
  const controller = new AbortController();
  const result = shootKeptPage(page, url, frame, { name: 'test', signal: controller.signal, timeoutMs: 1000 });
  await vi.advanceTimersByTimeAsync(17);
  return { pictures, result, emit, stop, controller };
}

it('waits the full quiet interval from the last activity without rounding up to another poll', async () => {
  const { pictures, result, stop } = await camera();
  await vi.advanceTimersByTimeAsync(132);
  expect(pictures).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(pictures).toEqual([150]);
  expect((await result).ok).toBe(true);
  expect(stop).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('waits for the last image to finish and the whole quiet interval again', async () => {
  const { pictures, result, emit } = await camera();
  const image = { type: 'Image', requestId: '2' };
  await vi.advanceTimersByTimeAsync(92);
  emit('Network.requestWillBeSent', image);
  await vi.advanceTimersByTimeAsync(200);
  expect(pictures).toEqual([]);
  emit('Network.loadingFinished', image);
  await vi.advanceTimersByTimeAsync(149);
  expect(pictures).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(pictures).toEqual([459]);
  expect((await result).ok).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['fetch', 'cancel', 'timeout'])('stops without a picture or timer on %s', async (reason) => {
  const { pictures, result, emit, stop, controller } = await camera();
  emit('Network.requestWillBeSent', { type: 'Font', requestId: '2' });
  if (reason === 'fetch') {
    const request = { type: 'Fetch', requestId: '3' };
    emit('Network.requestWillBeSent', request);
    emit('Network.responseReceived', { ...request, response: { status: 503 } });
  } else if (reason === 'cancel') controller.abort();
  await vi.advanceTimersByTimeAsync(1000);
  expect(await result).toMatchObject({
    ok: false,
    why: expect.stringMatching(reason === 'fetch' ? /503/ : reason === 'cancel' ? /called off/ : /too long/)
  });
  expect(pictures).toEqual([]);
  expect(stop).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
