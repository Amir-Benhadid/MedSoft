import { describe, expect, it } from 'vitest';
import { normalizeDiagnosticEvent, parseSupportReport } from '@/electron/lib/support-contract';

const event = {
    timestamp: '2026-11-29T12:00:00.000Z', sessionId: 'a4e633ea-deed-4498-950f-d0c0cebc862c',
    appVersion: '1.1.9', platform: 'linux', level: 'info', status: 200, event: 'rpc.completed',
    durationMs: 10, context: { procedure: 'appointments.create', consultationTypeId: 2 },
};
const report = { schemaVersion: 1, reportId: 'a4e633ea-deed-4498-950f-d0c0cebc862d', createdAt: event.timestamp, appVersion: '1.1.9', platform: 'linux', events: [event] };

describe('support upload contract', () => {
    it('allows diagnostic metadata but strips patient information, secrets and arbitrary fields', () => {
        expect(normalizeDiagnosticEvent({ ...event, patient: 'Private Name', context: { ...event.context, patientId: 'private', token: 'secret', message: 'clinical note' } })).toEqual(event);
    });
    it('validates a complete versioned report', () => {
        expect(parseSupportReport(report)).toEqual(report);
    });
    it.each([
        { ...report, reportId: '../../database' },
        { ...report, schemaVersion: 2 },
        { ...report, events: [{ ...event, context: { patientId: 'private' } }] },
        { ...report, extra: 'secret' },
    ])('rejects unsafe or unsupported reports', value => {
        expect(() => parseSupportReport(value)).toThrow();
    });
});
