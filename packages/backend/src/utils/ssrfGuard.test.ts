import { describe, expect, it } from 'bun:test';
import { assertSafePublicUrl } from './ssrfGuard';

/**
 * The port policy. Literal addresses keep these off the resolver: what is under
 * test is which ports a policy admits and that the address checks never relax.
 */
const PUBLIC = '93.184.216.34';

describe('assertSafePublicUrl ports', () => {
  it('admits only 80 and 443 by default', async () => {
    expect((await assertSafePublicUrl(`http://${PUBLIC}/a`)).ok).toBe(true);
    expect((await assertSafePublicUrl(`https://${PUBLIC}:443/a`)).ok).toBe(true);
    const refused = await assertSafePublicUrl(`http://${PUBLIC}:8000/a`);
    expect(refused).toEqual({ ok: false, reason: 'disallowed port 8000' });
  });

  it("admits an unprivileged port under the 'stream' policy, a radio station's Icecast port", async () => {
    for (const port of [8000, 8088, 8443, 30443, 1024, 65535]) {
      expect((await assertSafePublicUrl(`http://${PUBLIC}:${port}/live`, 'stream')).ok).toBe(true);
    }
    expect((await assertSafePublicUrl(`http://${PUBLIC}/live`, 'stream')).ok).toBe(true);
  });

  it("still refuses a privileged port other than 80 and 443 under 'stream'", async () => {
    for (const port of [22, 25, 53, 1023]) {
      const result = await assertSafePublicUrl(`http://${PUBLIC}:${port}/`, 'stream');
      expect(result).toEqual({ ok: false, reason: `disallowed port ${port}` });
    }
  });

  it("never relaxes the address checks under 'stream'", async () => {
    for (const host of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '192.168.1.1']) {
      const result = await assertSafePublicUrl(`http://${host}:8000/`, 'stream');
      expect(result.ok).toBe(false);
    }
    expect((await assertSafePublicUrl('http://localhost:8000/', 'stream')).ok).toBe(false);
  });
});
