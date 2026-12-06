import { constants, openSync, readFileSync, closeSync, fstatSync } from 'node:fs';
import { mkdir, open, readdir, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { MAX_REPORT_BYTES, MAX_REPORT_EVENTS, UUID_PATTERN, normalizeDiagnosticEvent, parseSupportReport } from './support-contract.js';
import type { DiagnosticEvent, SupportReport } from './support-contract.js';

export interface SupportConfig { endpoint: string; uploadToken: string }
interface UploadResponse { ok: boolean; status: number; json: () => Promise<unknown> }
type Transport = (endpoint: string, options: RequestInit) => Promise<UploadResponse>;
interface QueuedReport {
    kind: 'medsoft-consented-report-v1'; endpoint: string; consentedAt: number;
    attempts: number; nextAttemptAt: number; blocked: boolean; report: SupportReport;
}

function validEndpoint(endpoint: unknown): endpoint is string {
    if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
    try {
        const url = new URL(endpoint);
        return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search && url.pathname === '/reports';
    } catch { return false; }
}

/** Configuration stays in the main process. This token can upload only, never read reports. */
export function loadSupportConfig(userDataDirectory: string, env: NodeJS.ProcessEnv = process.env): SupportConfig | null {
    let value: unknown;
    if (env.MEDSOFT_SUPPORT_URL || env.MEDSOFT_SUPPORT_TOKEN) {
        value = { endpoint: env.MEDSOFT_SUPPORT_URL, uploadToken: env.MEDSOFT_SUPPORT_TOKEN };
    } else {
        let fd: number;
        try { fd = openSync(path.join(userDataDirectory, 'support-config.json'), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new Error('Support configuration unavailable'); }
        try {
            const stat = fstatSync(fd);
            if (!stat.isFile() || stat.size > 4096) throw new Error('Invalid support configuration');
            value = JSON.parse(readFileSync(fd, 'utf8'));
        } finally { closeSync(fd); }
    }
    const config = value as Partial<SupportConfig> | null;
    if (!config || !validEndpoint(config.endpoint) || typeof config.uploadToken !== 'string' || !/^[a-zA-Z0-9_-]{32,128}$/.test(config.uploadToken)) throw new Error('Configure an HTTPS support URL and installation upload token');
    return { endpoint: config.endpoint, uploadToken: config.uploadToken };
}

async function defaultTransport(endpoint: string, options: RequestInit): Promise<UploadResponse> {
    const response = await fetch(endpoint, options);
    // A compromised/misconfigured endpoint cannot return an unbounded response body.
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    if (reader) {
        try {
            while (true) {
                const result = await reader.read();
                if (result.done) break;
                bytes += result.value.byteLength;
                if (bytes > 4096) throw new Error('Invalid support acknowledgement');
                chunks.push(result.value);
            }
        } finally { await reader.cancel().catch(() => {}); }
    }
    return { ok: response.ok, status: response.status, json: async () => JSON.parse(Buffer.concat(chunks).toString('utf8')) };
}

export class DiagnosticSupport {
    private readonly options: { userDataDirectory: string; logsDirectory: string; appVersion: string; platform: string; loadConfig?: () => SupportConfig | null; transport?: Transport };
    private readonly outbox: string;
    private busy = false;
    private timer?: ReturnType<typeof setInterval>;

    constructor(options: DiagnosticSupport['options']) {
        this.options = options;
        this.outbox = path.join(options.userDataDirectory, 'support-outbox');
    }
    configuration() { return this.options.loadConfig ? this.options.loadConfig() : loadSupportConfig(this.options.userDataDirectory); }

    private async filenames() {
        try { return (await readdir(this.outbox)).filter(name => name.endsWith('.json') && UUID_PATTERN.test(name.slice(0, -5))).sort(); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    }
    private async readQueued(name: string): Promise<QueuedReport> {
        if (!name.endsWith('.json') || !UUID_PATTERN.test(name.slice(0, -5))) throw new Error('Invalid queue filename');
        const file = await open(path.join(this.outbox, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
            const stat = await file.stat();
            if (!stat.isFile() || stat.size > MAX_REPORT_BYTES + 4096) throw new Error('Invalid queue file');
            const value = JSON.parse(await file.readFile('utf8')) as QueuedReport;
            if (value.kind !== 'medsoft-consented-report-v1' || !validEndpoint(value.endpoint)
                || !Number.isFinite(value.consentedAt) || !Number.isSafeInteger(value.attempts) || value.attempts < 0
                || !Number.isFinite(value.nextAttemptAt) || typeof value.blocked !== 'boolean') throw new Error('Queue ownership mismatch');
            const report = parseSupportReport(value.report);
            if (`${report.reportId}.json` !== name) throw new Error('Queue ownership mismatch');
            return { ...value, report };
        } finally { await file.close(); }
    }
    async pendingCount() { return (await this.filenames()).length; }

    private async buildReport(): Promise<SupportReport> {
        const newest: DiagnosticEvent[] = [];
        for (let index = 0; index < 5 && newest.length < MAX_REPORT_EVENTS; index++) {
            const name = index === 0 ? 'diagnostics.jsonl' : `diagnostics.jsonl.${index}`;
            let file;
            try { file = await open(path.join(this.options.logsDirectory, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
            catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
            try {
                const stat = await file.stat();
                if (!stat.isFile()) continue;
                const start = Math.max(0, stat.size - MAX_REPORT_BYTES);
                const buffer = Buffer.alloc(Math.min(stat.size, MAX_REPORT_BYTES));
                const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
                const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
                if (start > 0) lines.shift(); // The first line may be a partial JSON record.
                for (const line of lines.reverse()) {
                    if (!line.trim()) continue;
                    try {
                        const event = normalizeDiagnosticEvent(JSON.parse(line));
                        if (event) newest.push(event);
                    } catch { /* Ignore incomplete lines, never upload raw text. */ }
                    if (newest.length === MAX_REPORT_EVENTS) break;
                }
            } finally { await file.close(); }
        }
        const report: SupportReport = {
            schemaVersion: 1, reportId: randomUUID(), createdAt: new Date().toISOString(),
            appVersion: this.options.appVersion, platform: this.options.platform, events: newest.reverse(),
        };
        while (Buffer.byteLength(JSON.stringify(report)) > MAX_REPORT_BYTES) report.events.shift();
        return parseSupportReport(report);
    }

    /** Only call after the user agrees to this destination and automatic retries. */
    async enqueueConsentedReport() {
        if (this.busy) throw new Error('Support upload in progress');
        this.busy = true;
        try {
            const config = this.configuration();
            if (!config) throw new Error('Support not configured');
            if (await this.pendingCount() >= 5) throw new Error('Queue full');
            const report = await this.buildReport();
            const queued: QueuedReport = { kind: 'medsoft-consented-report-v1', endpoint: config.endpoint,
                consentedAt: Date.now(), attempts: 0, nextAttemptAt: 0, blocked: false, report };
            await mkdir(this.outbox, { recursive: true, mode: 0o700 });
            await writeFile(path.join(this.outbox, `${report.reportId}.json`), JSON.stringify(queued), { flag: 'wx', mode: 0o600 });
            return report.reportId;
        } finally { this.busy = false; }
    }

    async flush(force = false) {
        const result = { sent: 0, blocked: 0, pending: await this.pendingCount() };
        if (this.busy || result.pending === 0) return result;
        this.busy = true;
        try {
            let config: SupportConfig | null = null;
            try { config = this.configuration(); } catch { /* Retention still runs with missing/invalid configuration. */ }
            for (const name of await this.filenames()) {
                let queued: QueuedReport;
                try { queued = await this.readQueued(name); } catch { result.blocked++; continue; }
                const filename = path.join(this.outbox, name);
                if (Date.now() - queued.consentedAt > 7 * 86400000) { await unlink(filename); continue; }
                if (!config || queued.endpoint !== config.endpoint || (!force && queued.blocked)) { result.blocked++; continue; }
                if (!force && queued.nextAttemptAt > Date.now()) continue;
                try {
                    const response = await (this.options.transport ?? defaultTransport)(config.endpoint, {
                        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
                        headers: { Authorization: `Bearer ${config.uploadToken}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify(queued.report),
                    });
                    if (response.ok) {
                        const ack = await response.json() as { received?: boolean; reportId?: string };
                        if (ack?.received !== true || ack.reportId !== queued.report.reportId) throw new Error('Invalid acknowledgement');
                        await unlink(filename);
                        result.sent++;
                        continue;
                    }
                    queued.blocked = response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status);
                } catch { queued.blocked = false; }
                queued.attempts++;
                queued.nextAttemptAt = Date.now() + Math.min(3600000, 300000 * 2 ** Math.min(queued.attempts - 1, 4));
                await writeFile(filename, JSON.stringify(queued), { flag: constants.O_WRONLY | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0), mode: 0o600 });
                if (queued.blocked) result.blocked++;
            }
            result.pending = await this.pendingCount();
            return result;
        } finally { this.busy = false; }
    }

    async clearPending() {
        if (this.busy) throw new Error('Support upload in progress');
        this.busy = true;
        try {
            for (const name of await this.filenames()) {
                await this.readQueued(name); // Ownership evidence before deleting a single known queue file.
                await unlink(path.join(this.outbox, name));
            }
        } finally { this.busy = false; }
    }
    startRetries() {
        if (this.timer) return;
        void this.flush().catch(() => {});
        this.timer = setInterval(() => { void this.flush().catch(() => {}); }, 300000);
        this.timer.unref?.();
    }
    stopRetries() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
}
