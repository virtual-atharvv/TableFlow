import { describe, expect, it } from 'vitest';
import { InMemoryEmailProvider } from './index.js';

describe('EmailProvider', () => {
  it('captures messages in InMemoryEmailProvider', async () => {
    const provider = new InMemoryEmailProvider();
    const res = await provider.send({
      to: 'guest@example.com',
      subject: 'Your receipt',
      html: '<p>Thank you</p>',
      text: 'Thank you',
    });
    expect(res.providerMessageId).toMatch(/^mem_/);
    expect(provider.sent).toHaveLength(1);
  });
});
