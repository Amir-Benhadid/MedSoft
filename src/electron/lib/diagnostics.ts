import { appendFileSync, closeSync, constants, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, renameSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

type Context = Record<string, string | number | boolean | undefined>;

/** Deliberately excludes request/response bodies, patient IDs, messages and stacks. */
function safeContext(context: Context) {
    const result: Context = {};
    for (const key of ['port', 'services', 'consultationTypeId', 'code']) {
        if (typeof context[key] === 'number' && Number.isFinite(context[key])) result[key] = context[key];
    }
    for (const key of ['success', 'socket']) {
        if (typeof context[key] === 'boolean') result[key] = context[key];
    }
    for (const key of ['requestId', 'procedure', 'transport', 'state', 'mode', 'reason', 'errorKind', 'version', 'electron']) {
        const value = context[key];
        if (typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(value)) result[key] = value;
    }
    return result;
}

/** Local only. Bounded synchronous writes also survive an immediate process crash. */
export function createDiagnosticWriter(
    directory: string,
    metadata: { appVersion: string; platform: string },
    options: { maxBytes?: number; maxFiles?: number } = {},
) {
    const sessionId = randomUUID();
    const maxBytes = Math.max(1024, options.maxBytes ?? 2 * 1024 * 1024);
    const maxFiles = Math.max(1, Math.min(10, options.maxFiles ?? 5));
    const file = path.join(directory, 'diagnostics.jsonl');
    let disabled = false;
    const disable = () => {
        disabled = true;
        console.warn('MedSoft diagnostic file logging unavailable; console logging remains active.');
    };
    try { mkdirSync(directory, { recursive: true, mode: 0o700 }); } catch { disable(); }

    return (status: number, event: string, durationMs?: number, context: Context = {}) => {
        if (disabled) return;
        try {
            const line = JSON.stringify({
                timestamp: new Date().toISOString(), sessionId,
                appVersion: metadata.appVersion.slice(0, 64), platform: metadata.platform.slice(0, 32),
                level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', status,
                event: event.replace(/[^a-zA-Z0-9 ._-]/g, '').slice(0, 120),
                durationMs, context: safeContext(context),
            }) + '\n';
            // Never persist oversized records or follow a file symlink.
            if (Buffer.byteLength(line) > maxBytes) return;
            if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error('Unsafe diagnostic file');
            if (existsSync(file) && statSync(file).size + Buffer.byteLength(line) > maxBytes) {
                const oldest = maxFiles === 1 ? file : `${file}.${maxFiles - 1}`;
                if (existsSync(oldest)) unlinkSync(oldest);
                for (let i = maxFiles - 2; i >= 0; i--) {
                    const source = i === 0 ? file : `${file}.${i}`;
                    if (existsSync(source)) renameSync(source, `${file}.${i + 1}`);
                }
            }
            const fd = openSync(file, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
            try {
                if (process.platform !== 'win32') fchmodSync(fd, 0o600);
                appendFileSync(fd, line, 'utf8');
            } finally { closeSync(fd); }
        } catch { disable(); }
    };
}
