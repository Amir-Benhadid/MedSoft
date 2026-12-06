import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiagnosticSupport, loadSupportConfig } from '@/electron/lib/support-upload';
import { parseSupportReport } from '@/electron/lib/support-contract';

let root: string;
const endpoint = 'https://support.example.com/reports';
const config = { endpoint, uploadToken: 'u'.repeat(40) };
const event = { timestamp: '2026-11-29T12:00:00.000Z', sessionId: 'a4e633ea-deed-4498-950f-d0c0cebc862c', appVersion: '1.1.9', platform: 'linux', level: 'info', status: 200, event: 'rpc.completed', context: { consultationTypeId: 2, patientId: 'private' } };
beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'medsoft-support-client-'));
    await mkdir(path.join(root, 'logs'));
    await writeFile(path.join(root, 'logs', 'diagnostics.jsonl'), JSON.stringify({ ...event, notes: 'private clinical note' }) + '\n');
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function service(transport: ReturnType<typeof vi.fn>, loadConfig = () => config) {
    return new DiagnosticSupport({ userDataDirectory: root, logsDirectory: path.join(root, 'logs'), appVersion: '1.1.9', platform: 'linux', loadConfig, transport });
}
const success = async (_url: string, options: RequestInit) => ({
    ok: true, status: 201,
    json: async () => ({ received: true, reportId: JSON.parse(String(options.body)).reportId }),
});

describe('opt-in support uploads', () => {
    it('does not upload or create an outbox report without explicit consent', async () => {
        const transport = vi.fn();
        const client = service(transport);
        await client.flush();
        expect(transport).not.toHaveBeenCalled();
        expect(await client.pendingCount()).toBe(0);
    });

    it('sends only the shared allowlisted contract and deletes an acknowledged report', async () => {
        const transport = vi.fn(success);
        const client = service(transport);
        await client.enqueueConsentedReport();
        expect(transport).not.toHaveBeenCalled();
        const result = await client.flush();
        expect(result.sent).toBe(1);
        expect(await client.pendingCount()).toBe(0);
        const [url, options] = transport.mock.calls[0];
        expect(url).toBe(endpoint);
        expect(options.redirect).toBe('error');
        expect(options.headers.Authorization).toBe(`Bearer ${config.uploadToken}`);
        const report = parseSupportReport(JSON.parse(options.body));
        expect(report.events[0].context.consultationTypeId).toBe(2);
        expect(options.body).not.toMatch(/private|patientId|notes/);
    });

    it('retains the same report ID across an offline retry without saving the credential in the queue', async () => {
        const transport = vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementation(success);
        const client = service(transport);
        await client.enqueueConsentedReport();
        await client.flush();
        expect(await client.pendingCount()).toBe(1);
        const [filename] = await readdir(path.join(root, 'support-outbox'));
        expect(await readFile(path.join(root, 'support-outbox', filename), 'utf8')).not.toContain(config.uploadToken);
        await client.flush(true);
        expect(await client.pendingCount()).toBe(0);
        expect(JSON.parse(transport.mock.calls[0][1].body).reportId).toBe(JSON.parse(transport.mock.calls[1][1].body).reportId);
    });

    it('does not silently forward a consented report to a changed destination', async () => {
        let current = config;
        const transport = vi.fn(success);
        const client = service(transport, () => current);
        await client.enqueueConsentedReport();
        current = { ...config, endpoint: 'https://other.example.com/reports' };
        await client.flush(true);
        expect(transport).not.toHaveBeenCalled();
        expect(await client.pendingCount()).toBe(1);
    });

    it('bounds the queue and allows consent to be withdrawn by deleting pending reports', async () => {
        const client = service(vi.fn());
        for (let i = 0; i < 5; i++) await client.enqueueConsentedReport();
        await expect(client.enqueueConsentedReport()).rejects.toThrow('Queue full');
        await client.clearPending();
        expect(await client.pendingCount()).toBe(0);
    });

    it('blocks permanent HTTP errors from automatic retry', async () => {
        const transport = vi.fn().mockResolvedValue({ ok: false, status: 401 });
        const client = service(transport);
        await client.enqueueConsentedReport();
        expect((await client.flush()).blocked).toBe(1);
        await client.flush();
        expect(transport).toHaveBeenCalledTimes(1);
        await client.flush(true);
        expect(transport).toHaveBeenCalledTimes(2);
    });

    it('requires HTTPS and an upload-only credential in the local configuration', async () => {
        await writeFile(path.join(root, 'support-config.json'), JSON.stringify(config));
        expect(loadSupportConfig(root, {})).toEqual(config);
        await writeFile(path.join(root, 'support-config.json'), JSON.stringify({ ...config, endpoint: 'http://support.example.com/reports' }));
        expect(() => loadSupportConfig(root, {})).toThrow();
    });

    it('expires consented copies after seven days even if configuration was removed', async () => {
        let current: typeof config | null = config;
        const transport = vi.fn();
        const client = service(transport, () => current!);
        await client.enqueueConsentedReport();
        const [name] = await readdir(path.join(root, 'support-outbox'));
        const filename = path.join(root, 'support-outbox', name);
        const queued = JSON.parse(await readFile(filename, 'utf8'));
        queued.consentedAt -= 8 * 86400000;
        await writeFile(filename, JSON.stringify(queued));
        current = null;
        await client.flush();
        expect(await client.pendingCount()).toBe(0);
        expect(transport).not.toHaveBeenCalled();
    });
});
