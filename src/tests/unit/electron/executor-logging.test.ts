import { beforeEach, describe, expect, it, vi } from 'vitest';
import { executeORPC } from '@/electron/orpc/executor';

const mocks = vi.hoisted(() => ({ handler: vi.fn(), info: vi.fn(), finish: vi.fn(), start: vi.fn(() => 100) }));
vi.mock('@/electron/orpc/router.js', () => ({ appRouter: {
    appointments: { create: { '~orpc': { handler: mocks.handler } } },
} }));
vi.mock('@/electron/lib/log.js', () => ({ log: mocks }));
beforeEach(() => { vi.clearAllMocks(); });

describe('RPC diagnostic events', () => {
    it('correlates start and completion without logging request or response contents', async () => {
        mocks.handler.mockResolvedValue({ id: 'private-patient', notes: 'private-notes' });
        const result = await executeORPC('appointments.create', { consultation_type_id: 2, name: 'Private Name', notes: 'private-notes' }, 'ipc');
        expect(result.error).toBeNull();
        expect(mocks.info).toHaveBeenCalledWith('rpc.started', expect.objectContaining({ procedure: 'appointments.create', transport: 'ipc', consultationTypeId: 2 }));
        const context = mocks.info.mock.calls[0][1];
        expect(mocks.finish).toHaveBeenCalledWith(200, 'rpc.completed', 100, context);
        expect(JSON.stringify(mocks.info.mock.calls)).not.toMatch(/Private|private/);
        expect(context.requestId).toBeTruthy();
    });

    it('records failure without persisting potentially sensitive exception messages', async () => {
        mocks.handler.mockRejectedValue(new Error('private clinical note in database error'));
        const result = await executeORPC('appointments.create', {}, 'http');
        expect(result.error).toBeTruthy();
        expect(mocks.finish).toHaveBeenCalledWith(500, 'rpc.failed', 100, expect.objectContaining({ transport: 'http' }));
        expect(JSON.stringify(mocks.finish.mock.calls)).not.toContain('private');
    });

    it('does not claim success when a handler returns success: false', async () => {
        mocks.handler.mockResolvedValue({ success: false });
        await executeORPC('appointments.create', {}, 'http');
        expect(mocks.finish).toHaveBeenCalledWith(500, 'rpc.failed', 100, expect.any(Object));
    });

    it('does not echo arbitrary invalid procedure names into the log', async () => {
        await executeORPC('private-patient-name', {}, 'http');
        expect(mocks.finish).toHaveBeenCalledWith(500, 'rpc.failed', 100, expect.objectContaining({ procedure: 'unknown' }));
        expect(JSON.stringify(mocks.finish.mock.calls)).not.toContain('private-patient-name');
    });
});
