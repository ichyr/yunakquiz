import { afterEach, describe, expect, it, vi } from 'vitest';
import { request } from './client.ts';

async function sentHeaders(...args: Parameters<typeof request>) {
  const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', fetchMock);
  await request(...args);
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return init.headers as Record<string, string>;
}

// CloudFront signs requests to the API's function URL, which needs the body's hash from the viewer.
describe('payload hash header', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the SHA-256 of the body on a mutating request', async () => {
    // Known digest of the two bytes `{}`.
    expect((await sentHeaders('POST', '/logout', {}))['x-amz-content-sha256']).toBe(
      '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
    );
  });

  it('sends the empty-body SHA-256 on a mutating request without a body', async () => {
    expect((await sentHeaders('DELETE', '/x'))['x-amz-content-sha256']).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('sends none on a GET', async () => {
    expect(await sentHeaders('GET', '/me')).not.toHaveProperty('x-amz-content-sha256');
  });
});
