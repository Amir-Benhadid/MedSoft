import { describe, expect, it, vi } from 'vitest';
import { createSupportDialog } from '@/electron/lib/support-dialog';

function fixture(response: number) {
    const support = {
        configuration: vi.fn(() => ({ endpoint: 'https://support.example.com/reports', uploadToken: 'secret' })),
        pendingCount: vi.fn().mockResolvedValue(0), enqueueConsentedReport: vi.fn(),
        flush: vi.fn().mockResolvedValue({ sent: 1, pending: 0, blocked: 0 }), clearPending: vi.fn(),
    };
    const showBox = vi.fn().mockResolvedValue({ response });
    return { support, showBox, open: createSupportDialog(support, showBox) };
}

describe('native diagnostic consent', () => {
    it('does not queue or send if the user cancels', async () => {
        const f = fixture(3);
        await f.open();
        expect(f.support.enqueueConsentedReport).not.toHaveBeenCalled();
        expect(f.support.flush).not.toHaveBeenCalled();
        expect(f.showBox.mock.calls[0][0].detail).toContain('https://support.example.com');
        expect(f.showBox.mock.calls[0][0].detail).not.toContain('secret');
    });
    it('queues and sends only after consent', async () => {
        const f = fixture(0);
        await f.open();
        expect(f.support.enqueueConsentedReport).toHaveBeenCalledOnce();
        expect(f.support.flush).toHaveBeenCalledWith(true);
    });
    it('does not upload when configuration is missing', async () => {
        const f = fixture(0);
        f.support.configuration.mockReturnValue(null as never);
        await f.open();
        expect(f.support.enqueueConsentedReport).not.toHaveBeenCalled();
        expect(f.showBox.mock.calls[0][0].message).toContain('non configuré');
    });

    it('allows queued consent to be withdrawn even after support was unconfigured', async () => {
        const f = fixture(1);
        f.support.configuration.mockReturnValue(null as never);
        await f.open();
        expect(f.support.clearPending).toHaveBeenCalledOnce();
        expect(f.support.flush).not.toHaveBeenCalled();
    });
});
