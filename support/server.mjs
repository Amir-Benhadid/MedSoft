import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, constants } from 'node:fs';
import { lstat, readdir, open, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MAX_REPORT_BYTES, UUID_PATTERN, parseSupportReport } from '../src/electron/lib/support-contract.ts';

const digest = value => createHash('sha256').update(value).digest();
const handlePattern = /^[a-f0-9]{16}-[a-f0-9-]{36}$/;
const validToken = token => typeof token === 'string' && /^[a-zA-Z0-9_-]{32,128}$/.test(token);

function readBody(request) {
    return new Promise((resolve, reject) => {
        let size = 0;
        let exceeded = false;
        const chunks = [];
        request.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_REPORT_BYTES) {
                if (!exceeded) reject(Object.assign(new Error('Too large'), { status: 413 }));
                exceeded = true;
                chunks.length = 0;
            } else if (!exceeded) chunks.push(chunk);
        });
        request.on('end', () => { if (!exceeded) resolve(Buffer.concat(chunks).toString('utf8')); });
        request.on('error', reject);
        request.on('aborted', () => reject(new Error('Aborted')));
    });
}

export function createSupportServer({ directory, uploadTokens, adminToken, notify = async () => {}, hourlyLimit = 20, maxReports = 100, retentionDays = 14 }) {
    if (!Array.isArray(uploadTokens) || uploadTokens.length < 1 || uploadTokens.length > 100
        || !uploadTokens.every(validToken) || !validToken(adminToken) || uploadTokens.includes(adminToken)) throw new Error('Configure distinct strong upload and admin tokens');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const clients = uploadTokens.map(token => ({ hash: digest(token), bucket: 0, count: 0 }));
    const admin = digest(adminToken);
    let writes = Promise.resolve();
    let activeUploads = 0;

    async function ownedReport(handle) {
        if (!handlePattern.test(handle) || !UUID_PATTERN.test(handle.slice(17))) throw new Error('Invalid report handle');
        const filename = path.join(directory, `${handle}.json`);
        const file = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
            const stat = await file.stat();
            if (!stat.isFile() || stat.size > MAX_REPORT_BYTES) throw new Error('Invalid report file');
            const report = parseSupportReport(JSON.parse(await file.readFile('utf8')));
            if (report.reportId !== handle.slice(17)) throw new Error('Report ownership mismatch');
            return { filename, report, stat };
        } finally { await file.close(); }
    }
    async function reports() {
        const entries = [];
        for (const name of await readdir(directory)) {
            if (!name.endsWith('.json') || !handlePattern.test(name.slice(0, -5))) continue;
            const stat = await lstat(path.join(directory, name));
            if (stat.isFile() && !stat.isSymbolicLink()) entries.push({ handle: name.slice(0, -5), mtime: stat.mtimeMs });
        }
        return entries.sort((a, b) => b.mtime - a.mtime);
    }
    async function prune(keepHandle) {
        const entries = await reports();
        if (keepHandle) entries.sort((a, b) => Number(b.handle === keepHandle) - Number(a.handle === keepHandle) || b.mtime - a.mtime);
        for (let i = 0; i < entries.length; i++) {
            if (i < maxReports && entries[i].mtime >= Date.now() - retentionDays * 86400000) continue;
            // Verify the report marker and ID before deleting only this receiver-owned file.
            const owned = await ownedReport(entries[i].handle);
            await unlink(owned.filename);
        }
    }

    const server = http.createServer(async (request, response) => {
        response.setHeader('Content-Type', 'application/json');
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
        const send = (status, body) => { response.writeHead(status); response.end(JSON.stringify(body)); };
        try {
            const route = request.url;
            if (route === '/health' && request.method === 'GET') return send(200, { ok: true });
            const authorization = request.headers.authorization;
            const candidate = digest(typeof authorization === 'string' && authorization.length < 160 && authorization.startsWith('Bearer ') ? authorization.slice(7) : '');
            if (request.method === 'POST' && route === '/reports') {
                const client = clients.find(entry => timingSafeEqual(entry.hash, candidate));
                if (!client) return send(401, { error: 'Unauthorized' });
                const hour = Math.floor(Date.now() / 3600000);
                if (client.bucket !== hour) { client.bucket = hour; client.count = 0; }
                if (++client.count > hourlyLimit || activeUploads >= 4) {
                    response.setHeader('Retry-After', '3600');
                    return send(429, { error: 'Try later' });
                }
                if (request.headers['content-type'] !== 'application/json' || request.headers['content-encoding']) return send(415, { error: 'JSON required' });
                activeUploads++;
                try {
                    const body = await readBody(request);
                    let report;
                    try { report = parseSupportReport(JSON.parse(body)); } catch { return send(422, { error: 'Invalid report' }); }
                    const handle = `${client.hash.toString('hex').slice(0, 16)}-${report.reportId}`;
                    const write = writes.then(async () => {
                        await prune();
                        try {
                            await ownedReport(handle);
                            return false;
                        } catch (error) { if (error.code !== 'ENOENT') throw error; }
                        await writeFile(path.join(directory, `${handle}.json`), JSON.stringify(report), { flag: 'wx', mode: 0o600 });
                        await prune(handle);
                        return true;
                    });
                    writes = write.catch(() => {});
                    const created = await write;
                    if (created) {
                        try { await notify(handle); } catch { console.warn('Support report stored; email notification failed.'); }
                    }
                    return send(created ? 201 : 200, { received: true, reportId: report.reportId });
                } finally { activeUploads--; }
            }
            if (!timingSafeEqual(admin, candidate)) return send(401, { error: 'Unauthorized' });
            if (request.method === 'GET' && route === '/reports') {
                await writes;
                await prune();
                return send(200, { reports: (await reports()).map(entry => entry.handle) });
            }
            if (request.method === 'GET' && route?.startsWith('/reports/')) {
                const handle = route.slice('/reports/'.length);
                if (!handlePattern.test(handle)) return send(404, { error: 'Not found' });
                try {
                    const owned = await ownedReport(handle);
                    if (owned.stat.mtimeMs < Date.now() - retentionDays * 86400000) return send(404, { error: 'Expired' });
                    return send(200, owned.report);
                } catch { return send(404, { error: 'Not found' }); }
            }
            return send(404, { error: 'Not found' });
        } catch (error) { if (!response.headersSent) send(error.status === 413 ? 413 : 503, { error: 'Report unavailable' }); }
    });
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;
    server.timeout = 20000;
    const housekeeping = setInterval(() => {
        const cleanup = writes.then(prune);
        writes = cleanup.catch(() => console.warn('Support retention cleanup failed.'));
    }, 3600000);
    housekeeping.unref();
    server.on('close', () => clearInterval(housekeeping));
    return server;
}

export function emailNotifier(env = process.env) {
    const { RESEND_API_KEY, SUPPORT_EMAIL_FROM, SUPPORT_EMAIL_TO } = env;
    if (!RESEND_API_KEY && !SUPPORT_EMAIL_FROM && !SUPPORT_EMAIL_TO) return async () => {};
    if (!RESEND_API_KEY || !SUPPORT_EMAIL_FROM || !SUPPORT_EMAIL_TO) throw new Error('Complete the support email configuration');
    return async handle => {
        const response = await fetch('https://api.resend.com/emails', {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
            headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': handle },
            body: JSON.stringify({ from: SUPPORT_EMAIL_FROM, to: [SUPPORT_EMAIL_TO], subject: 'MedSoft diagnostic report received',
                text: `A diagnostic report is available: ${handle}\nRetrieve it through the authenticated support endpoint. No diagnostic contents are included in this email.` }),
        });
        await response.body?.cancel();
        if (!response.ok) throw new Error('Email delivery failed');
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const server = createSupportServer({
        directory: process.env.SUPPORT_DATA_DIR || '/data/reports',
        uploadTokens: (process.env.SUPPORT_UPLOAD_TOKENS || '').split(','), adminToken: process.env.SUPPORT_ADMIN_TOKEN,
        notify: emailNotifier(),
    });
    server.listen(Number(process.env.PORT || 8787), process.env.SUPPORT_BIND || '127.0.0.1', () => console.log('MedSoft support receiver ready.'));
    for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(1), 15000).unref();
    });
}
