import { describe, expect, test } from 'bun:test';
import { createApp } from '../server/app.ts';

function get(app: ReturnType<typeof createApp>, path: string): Promise<Response> {
  return app.fetch(
    new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local' } }),
    '127.0.0.1',
    false,
  );
}

const csp = (res: Response) => res.headers.get('content-security-policy') ?? '';

describe('security headers on every answer', () => {
  test('a signed-in surface refuses framing and inline script', async () => {
    const app = createApp(':memory:');
    const res = await get(app, '/healthz');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(csp(res)).toContain("script-src 'self'");
    expect(csp(res)).toContain("object-src 'none'");
    expect(csp(res)).toContain("base-uri 'self'");
    expect(csp(res)).toContain("frame-ancestors 'self'");
  });

  test('the login-free wall may sit inside a kiosk or dashboard', async () => {
    const app = createApp(':memory:');
    const res = await get(app, '/panel');
    expect(csp(res)).not.toContain('frame-ancestors');
    expect(res.headers.get('x-frame-options')).toBeNull();
    // A voice letter is recorded locally and played back from a blob URL.
    expect(csp(res)).toContain("media-src 'self' data: blob:");
    expect(res.headers.get('permissions-policy')).toContain('microphone=(self)');
  });
});
