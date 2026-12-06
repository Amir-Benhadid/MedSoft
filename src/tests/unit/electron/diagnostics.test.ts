import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDiagnosticWriter } from '@/electron/lib/diagnostics';
import { log } from '@/electron/lib/log';

let directory: string;
beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), 'medsoft-diagnostics-')); });
afterEach(() => { vi.restoreAllMocks(); rmSync(directory, { recursive: true, force: true }); });

describe('local diagnostic logs', () => {
    it('persists existing application logger events without storing raw error messages', () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        log.configureFileLogging(directory, { appVersion: '1.1.9', platform: 'linux' });
        log.error('updater.check', { message: 'Private Name in an exception', code: 500 });
        const text = readFileSync(path.join(directory, 'diagnostics.jsonl'), 'utf8');
        expect(JSON.parse(text)).toMatchObject({ level: 'error', event: 'updater.check', context: { code: 500 } });
        expect(text).not.toContain('Private');
    });

    it('writes structured events with session, version, timestamp and safe metadata only', () => {
        const write = createDiagnosticWriter(directory, { appVersion: '1.1.9', platform: 'linux' });
        write(200, 'rpc.completed', 12, {
            requestId: 'request-1', procedure: 'appointments.create', consultationTypeId: 2,
            patient_id: 'private-id', name: 'Private Name', notes: 'Private diagnosis',
            pin: '1234', token: 'secret', message: 'Private database error',
        });
        const text = readFileSync(path.join(directory, 'diagnostics.jsonl'), 'utf8');
        const record = JSON.parse(text);
        expect(record).toMatchObject({ event: 'rpc.completed', status: 200, durationMs: 12, appVersion: '1.1.9', platform: 'linux', context: {
            requestId: 'request-1', procedure: 'appointments.create', consultationTypeId: 2,
        } });
        expect(record.sessionId).toBeTruthy();
        expect(new Date(record.timestamp).toISOString()).toBe(record.timestamp);
        expect(text).not.toMatch(/Private|private-id|1234|secret/);
        expect(statSync(path.join(directory, 'diagnostics.jsonl')).mode & 0o777).toBe(0o600);
    });

    it('rotates logs within the configured file count and size limit', () => {
        const write = createDiagnosticWriter(directory, { appVersion: 'test', platform: 'linux' }, { maxBytes: 1024, maxFiles: 3 });
        for (let i = 0; i < 60; i++) write(200, 'rpc.completed', i, { requestId: `request-${i}` });
        const files = readdirSync(directory);
        expect(files).toHaveLength(3);
        for (const file of files) {
            expect(statSync(path.join(directory, file)).size).toBeLessThanOrEqual(1024);
            for (const line of readFileSync(path.join(directory, file), 'utf8').trim().split('\n')) expect(() => JSON.parse(line)).not.toThrow();
        }
        expect(readFileSync(path.join(directory, 'diagnostics.jsonl'), 'utf8')).toContain('request-59');
    });

    it('never breaks the application if the log directory is unavailable', () => {
        const unavailable = path.join(directory, 'not-a-directory');
        writeFileSync(unavailable, 'occupied');
        expect(() => {
            const write = createDiagnosticWriter(unavailable, { appVersion: 'test', platform: 'linux' });
            write(500, 'rpc.failed', 1);
        }).not.toThrow();
    });

    it('handles single-file retention without creating backup files', () => {
        const write = createDiagnosticWriter(directory, { appVersion: 'test', platform: 'linux' }, { maxBytes: 1024, maxFiles: 1 });
        for (let i = 0; i < 20; i++) write(200, 'rpc.completed', i);
        expect(readdirSync(directory)).toEqual(['diagnostics.jsonl']);
        expect(statSync(path.join(directory, 'diagnostics.jsonl')).size).toBeLessThanOrEqual(1024);
    });
});
