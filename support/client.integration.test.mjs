import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createSupportServer } from './server.mjs';
import { DiagnosticSupport } from '../dist-electron/lib/support-upload.js';
import { createDiagnosticWriter } from '../dist-electron/lib/diagnostics.js';

test('compiled desktop client delivers an allowlisted report to the real receiver', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'medsoft-support-integration-'));
    const uploadToken = 'u'.repeat(40);
    const adminToken = 'a'.repeat(40);
    const server = createSupportServer({ directory: path.join(root, 'received'), uploadTokens: [uploadToken], adminToken });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const logs = path.join(root, 'logs');
    createDiagnosticWriter(logs, { appVersion: '1.1.9', platform: 'linux' })(200, 'rpc.completed', 10, {
        procedure: 'appointments.create', consultationTypeId: 2, patient: 'Private Name', token: 'private-key',
    });
    const client = new DiagnosticSupport({ userDataDirectory: root, logsDirectory: logs, appVersion: '1.1.9', platform: 'linux',
        loadConfig: () => ({ endpoint: 'https://test.example.com/reports', uploadToken }),
        // Test-only loopback adapter; production only accepts its configured HTTPS endpoint.
        transport: (_endpoint, options) => fetch(`${base}/reports`, options),
    });
    await client.enqueueConsentedReport();
    assert.equal((await client.flush()).sent, 1);
    assert.equal(await client.pendingCount(), 0);
    const list = await fetch(`${base}/reports`, { headers: { Authorization: `Bearer ${adminToken}` } });
    const { reports } = await list.json();
    assert.equal(reports.length, 1);
    const received = await fetch(`${base}/reports/${reports[0]}`, { headers: { Authorization: `Bearer ${adminToken}` } });
    const report = await received.json();
    assert.equal(report.events[0].context.consultationTypeId, 2);
    assert.doesNotMatch(JSON.stringify(report), /Private|private-key|patient/);
});
