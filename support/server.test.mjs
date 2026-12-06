import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSupportServer } from './server.mjs';

const uploadToken = 'u'.repeat(40);
const adminToken = 'a'.repeat(40);
const report = { schemaVersion: 1, reportId: 'a4e633ea-deed-4498-950f-d0c0cebc862d', createdAt: '2026-11-29T12:00:00.000Z', appVersion: '1.1.9', platform: 'linux', events: [] };

async function fixture(t, options = {}) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'medsoft-support-'));
    const notifications = [];
    const server = createSupportServer({ directory, uploadTokens: [uploadToken], adminToken, notify: async id => notifications.push(id), ...options });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }); });
    const url = `http://127.0.0.1:${server.address().port}`;
    const upload = (body = report, token = uploadToken) => fetch(`${url}/reports`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { directory, notifications, url, upload };
}

test('requires an upload credential and rejects arbitrary data', async t => {
    const f = await fixture(t);
    assert.equal((await f.upload(report, 'wrong')).status, 401);
    assert.equal((await f.upload({ ...report, patientName: 'private' })).status, 422);
    assert.deepEqual(await readdir(f.directory), []);
});

test('stores once, notifies once, and requires a separate admin credential for reading', async t => {
    const f = await fixture(t);
    const response = await f.upload();
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { received: true, reportId: report.reportId });
    assert.equal((await f.upload()).status, 200);
    assert.equal((await fetch(`${f.url}/reports`, { headers: { authorization: `Bearer ${uploadToken}` } })).status, 401);
    const list = await fetch(`${f.url}/reports`, { headers: { authorization: `Bearer ${adminToken}` } });
    const { reports } = await list.json();
    assert.equal(reports.length, 1);
    const download = await fetch(`${f.url}/reports/${reports[0]}`, { headers: { authorization: `Bearer ${adminToken}` } });
    assert.deepEqual(await download.json(), report);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.notifications.length, 1);
});

test('bounds request size and per-installation upload rate', async t => {
    const f = await fixture(t, { hourlyLimit: 2 });
    assert.equal((await f.upload({ extra: 'x'.repeat(1024 * 1024 + 1) })).status, 413);
    assert.equal((await f.upload()).status, 201);
    assert.equal((await f.upload()).status, 429);
});

test('bounds stored reports and rejects path traversal', async t => {
    const f = await fixture(t, { maxReports: 1 });
    await f.upload();
    await f.upload({ ...report, reportId: 'a4e633ea-deed-4498-950f-d0c0cebc862e' });
    assert.equal((await readdir(f.directory)).length, 1);
    assert.equal((await fetch(`${f.url}/reports/not-a-report`, { headers: { authorization: `Bearer ${adminToken}` } })).status, 404);
});
