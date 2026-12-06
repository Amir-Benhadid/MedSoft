// Shared by Electron and the standalone Node receiver. No runtime dependencies.
export const MAX_REPORT_BYTES = 1024 * 1024;
export const MAX_REPORT_EVENTS = 1000;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface DiagnosticEvent {
    timestamp: string;
    sessionId: string;
    appVersion: string;
    platform: string;
    level: string;
    status: number;
    event: string;
    durationMs?: number;
    context: Record<string, string | number | boolean>;
}
export interface SupportReport {
    schemaVersion: 1;
    reportId: string;
    createdAt: string;
    appVersion: string;
    platform: string;
    events: DiagnosticEvent[];
}

function object(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function timestamp(value: unknown): value is string {
    return typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function version(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-zA-Z.+_-]{1,64}$/.test(value);
}
function platform(value: unknown): value is string {
    return typeof value === 'string' && ['linux', 'win32', 'darwin', 'freebsd', 'openbsd', 'aix', 'sunos', 'android'].includes(value);
}

/** Rebuild instead of copying arbitrary log fields. This is also applied before upload. */
export function normalizeDiagnosticEvent(value: unknown): DiagnosticEvent | null {
    if (!object(value) || !timestamp(value.timestamp) || typeof value.sessionId !== 'string' || !UUID_PATTERN.test(value.sessionId)
        || !version(value.appVersion) || !platform(value.platform) || !['info', 'warn', 'error'].includes(String(value.level))
        || typeof value.status !== 'number' || !Number.isInteger(value.status) || value.status < 100 || value.status > 599
        || typeof value.event !== 'string' || !/^[a-zA-Z0-9 ._-]{1,120}$/.test(value.event)) return null;
    const context: DiagnosticEvent['context'] = {};
    if (object(value.context)) {
        for (const key of ['port', 'services', 'consultationTypeId', 'code']) {
            const entry = value.context[key];
            if (typeof entry === 'number' && Number.isSafeInteger(entry)) context[key] = entry;
        }
        for (const key of ['socket', 'success']) {
            if (typeof value.context[key] === 'boolean') context[key] = value.context[key];
        }
        const rules: Record<string, RegExp> = {
            requestId: UUID_PATTERN,
            procedure: /^[a-zA-Z]{1,40}\.[a-zA-Z]{1,40}$|^unknown$/,
            transport: /^(ipc|http|unknown)$/,
            state: /^(booked|present|waiting|in_consultation|in_rehabilitation|completed|paid|creance|left|pending|abandoned|already-running|already-starting|focus-existing|not-running|missing|new|invalid|in-progress)$/,
            mode: /^(development|production)$/,
            reason: /^(clean-exit|abnormal-exit|killed|crashed|oom|launch-failed|integrity-failure|memory-eviction|database-unavailable)$/,
            version: /^[0-9a-zA-Z.+_-]{1,64}$/, electron: /^[0-9a-zA-Z.+_-]{1,64}$/,
        };
        for (const [key, rule] of Object.entries(rules)) {
            const entry = value.context[key];
            if (typeof entry === 'string' && rule.test(entry)) context[key] = entry;
        }
    }
    const event: DiagnosticEvent = {
        timestamp: value.timestamp, sessionId: value.sessionId, appVersion: value.appVersion,
        platform: value.platform, level: String(value.level), status: value.status, event: value.event, context,
    };
    if (typeof value.durationMs === 'number' && Number.isFinite(value.durationMs) && value.durationMs >= 0) event.durationMs = value.durationMs;
    return event;
}

function equalShape(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equalShape(v, b[i]));
    if (!object(a) || !object(b)) return false;
    return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => Object.prototype.hasOwnProperty.call(b, key) && equalShape(a[key], b[key]));
}

/** Strict receiver-side validation: unknown fields are rejected, not silently retained. */
export function parseSupportReport(value: unknown): SupportReport {
    if (!object(value) || value.schemaVersion !== 1 || typeof value.reportId !== 'string' || !UUID_PATTERN.test(value.reportId)
        || !timestamp(value.createdAt) || !version(value.appVersion) || !platform(value.platform)
        || !Array.isArray(value.events) || value.events.length > MAX_REPORT_EVENTS) throw new Error('Invalid support report');
    const events = value.events.map(normalizeDiagnosticEvent);
    if (events.some(event => event === null)) throw new Error('Invalid diagnostic event');
    const report: SupportReport = {
        schemaVersion: 1, reportId: value.reportId, createdAt: value.createdAt,
        appVersion: value.appVersion, platform: value.platform, events: events as DiagnosticEvent[],
    };
    if (!equalShape(value, report)) throw new Error('Unexpected diagnostic fields');
    return report;
}
