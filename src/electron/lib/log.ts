import { createDiagnosticWriter } from './diagnostics.js';

type Context = Record<string, string | number | boolean | undefined>;
let diagnosticWriter: ReturnType<typeof createDiagnosticWriter> | undefined;

const useColor = (Boolean(process.stdout.isTTY) || process.env.MEDSOFT_LOG_COLOR === '1') && !process.env.NO_COLOR;
const isDebug = process.env.MEDSOFT_LOG_LEVEL === 'debug';

function formatContext(context: Context) {
	return Object.entries(context)
		.filter(([, value]) => value !== undefined)
		.map(([key, value]) => `${key}=${String(value).replace(/[\r\n]/g, ' ')}`)
		.join(' ');
}

function write(status: number, event: string, startedAt?: number, context: Context = {}) {
    diagnosticWriter?.(status, event, startedAt === undefined ? undefined : Math.round(performance.now() - startedAt), context);
	const color = status >= 500 ? '\x1b[31m' : status >= 400 ? '\x1b[33m' : '\x1b[36m';
	const prefix = `→ [${status}]`;
	const elapsed = startedAt === undefined ? '' : ` ${Math.round(performance.now() - startedAt)}ms`;
	const details = formatContext(context);
	const line = `${useColor ? `${color}${prefix}\x1b[0m` : prefix} ${event}${elapsed}${details ? ` ${details}` : ''}`;

	(status >= 500 ? console.error : status >= 400 ? console.warn : console.log)(line);
}

export const log = {
    configureFileLogging(directory: string, metadata: { appVersion: string; platform: string }) {
        diagnosticWriter = createDiagnosticWriter(directory, metadata);
    },
	info(event: string, context?: Context) {
		write(200, event, undefined, context);
	},
	warn(event: string, context?: Context) {
		write(400, event, undefined, context);
	},
	error(event: string, context?: Context) {
		write(500, event, undefined, context);
	},
	debug(event: string, context?: Context) {
		if (isDebug) write(200, event, undefined, context);
	},
	finish(status: number, event: string, startedAt: number, context?: Context) {
		write(status, event, startedAt, context);
	},
	start() {
		return performance.now();
	},
};
