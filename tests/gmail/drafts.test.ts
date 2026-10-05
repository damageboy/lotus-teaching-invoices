import { Buffer } from 'node:buffer';
import { describe, it, expect, vi } from 'vitest';
import { buildMimeMessage, createGmailDraft } from '../../src/lib/gmail/drafts';

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x2a]);

function draftInput() {
  return {
    pdfBytes: PDF_BYTES,
    to: 'studio@example.com',
    subject: 'Invoice 8/2026 - Jane Doe',
    body: 'Please find attached the invoice.',
    pdfFilename: 'studio-a-2026-08.pdf',
  };
}

function draftDependencies(overrides: Record<string, ReturnType<typeof vi.fn>> = {}) {
  return {
    invoke: vi.fn().mockResolvedValue(undefined),
    getAccessToken: vi.fn().mockResolvedValue('access-token-1'),
    openUrl: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function mime(subject = 'Invoice 8/2026 - Jane Doe') {
  return buildMimeMessage({
    to: 'studio@example.com',
    subject,
    body: 'Hello studio',
    pdfBase64: 'dGVzdA==',
    pdfFilename: 'my-invoice.pdf',
  });
}

function decodeRawMime(raw: string): string {
  const padded = raw
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(raw.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64').toString('utf8');
}

describe('buildMimeMessage', () => {
  it('builds a multipart message with headers, a text part, and the PDF attachment', () => {
    const message = mime();

    expect(message).toContain('To: studio@example.com');
    expect(message).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(message).toContain('Hello studio');
    expect(message).toContain('Content-Type: application/pdf; name="my-invoice.pdf"');
    expect(message).toContain('Content-Disposition: attachment; filename="my-invoice.pdf"');
    expect(message).toContain('Content-Transfer-Encoding: base64');
    expect(message).toContain('dGVzdA==');
    const boundary = message.match(/Content-Type: multipart\/mixed; boundary="([^"]+)"/)?.[1];
    expect(boundary).toBeDefined();
    expect(message).toContain(`--${boundary}`);
    expect(message).toContain(`--${boundary}--`);
  });

  it('leaves an ASCII-only subject unencoded', () => {
    expect(mime()).toContain('Subject: Invoice 8/2026 - Jane Doe');
  });

  it('RFC 2047-encodes a subject with non-ASCII characters', () => {
    const message = mime('Invoice 8/2026 - Müller');

    expect(message).toContain('Subject: =?UTF-8?B?');
    expect(message).not.toContain('Subject: Invoice 8/2026 - Müller');
  });
});

describe('createGmailDraft', () => {
  it('sends the exact Drive bytes, then opens Gmail drafts only after success', async () => {
    const dependencies = draftDependencies();

    await createGmailDraft(draftInput(), dependencies);

    const raw = dependencies.invoke.mock.calls[0]![1].rawMessage as string;
    expect(decodeRawMime(raw)).toContain(Buffer.from(PDF_BYTES).toString('base64'));
    expect(dependencies.invoke).toHaveBeenCalledWith('gmail_create_draft', {
      accessToken: 'access-token-1',
      rawMessage: raw,
    });
    expect(dependencies.openUrl).toHaveBeenCalledWith('https://mail.google.com/mail/#drafts');
    expect(dependencies.invoke.mock.invocationCallOrder[0]).toBeLessThan(
      dependencies.openUrl.mock.invocationCallOrder[0]!
    );
  });

  it('retries exactly once after a typed unauthorized response without rebuilding the message', async () => {
    const invoke = vi
      .fn()
      .mockRejectedValueOnce({
        code: 'unauthorized',
        status: 401,
        message: 'Authorization expired',
      })
      .mockResolvedValueOnce(undefined);
    const getAccessToken = vi
      .fn()
      .mockResolvedValueOnce('access-token-1')
      .mockResolvedValueOnce('access-token-2');

    await createGmailDraft(draftInput(), draftDependencies({ invoke, getAccessToken }));

    expect(getAccessToken).toHaveBeenNthCalledWith(1, { interactive: true });
    expect(getAccessToken).toHaveBeenNthCalledWith(2, { forceRefresh: true, interactive: false });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1]![1].rawMessage).toBe(invoke.mock.calls[0]![1].rawMessage);
    expect(invoke.mock.calls[1]![1].accessToken).toBe('access-token-2');
  });

  it.each([
    ['an unauthorized code without the typed 401 status', { code: 'unauthorized', status: 403 }],
    ['an error that merely mentions 401', new Error('request failed with 401 text')],
  ])('does not retry %s', async (_, error) => {
    const dependencies = draftDependencies({ invoke: vi.fn().mockRejectedValue(error) });

    await expect(createGmailDraft(draftInput(), dependencies)).rejects.toBe(error);

    expect(dependencies.invoke).toHaveBeenCalledTimes(1);
    expect(dependencies.getAccessToken).toHaveBeenCalledTimes(1);
    expect(dependencies.openUrl).not.toHaveBeenCalled();
  });
});
