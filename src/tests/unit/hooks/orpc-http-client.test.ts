import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { orpcClient } from '@/ui/lib/orpc/client';

const originalElectronAPI = window.electronAPI;
const fetchMock = vi.fn();

beforeEach(() => {
    window.electronAPI = {
        ...originalElectronAPI,
        checkSetup: vi.fn().mockResolvedValue({ config: { serverMode: 'client', serverIP: '127.0.0.1', serverPort: 4184 } }),
    };
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
});
afterEach(() => {
    window.electronAPI = originalElectronAPI;
    vi.unstubAllGlobals();
});

describe('LAN HTTP RPC errors', () => {
    it('rejects an HTTP-200 RPC error envelope from the real host executor', async () => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: null, error: { message: 'Database write failed', code: 'INTERNAL_ERROR' } }) });
        await expect(orpcClient.consultations.update({ id: 'consult-1', updates: { status: 'completed' } })).rejects.toThrow('Database write failed');
    });

    it('rejects a malformed response rather than resolving an undefined result', async () => {
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
        await expect(orpcClient.patients.get({ id: 'patient-1' })).rejects.toThrow();
    });

    it('preserves the host message on HTTP errors', async () => {
        fetchMock.mockResolvedValue({ ok: false, statusText: 'Internal Server Error', json: async () => ({ error: { message: 'Host is unavailable' } }) });
        await expect(orpcClient.patients.get({ id: 'patient-1' })).rejects.toThrow('Host is unavailable');
    });
});
