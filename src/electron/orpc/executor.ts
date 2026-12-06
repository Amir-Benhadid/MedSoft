import { appRouter } from './router.js';
import { randomUUID } from 'node:crypto';
import { log } from '../lib/log.js';

/**
 * Executes an oRPC procedure dynamically by name.
 * 
 * Shared logic between IPC (Electron) and HTTP (Server) handlers.
 * Parses the procedure path (e.g., "auth.verifyPin"), navigates to the handler,
 * and executes it with the provided input.
 *
 * @param procedure - The procedure path (e.g., "auth.verifyPin" or "patients.getAll")
 * @param input - The input data to pass to the procedure handler
 * @returns Promise resolving to an object with data and error properties
 */
export async function executeORPC(procedure: string, input: any, transport: 'ipc' | 'http' | 'unknown' = 'unknown') {
    const startedAt = log.start();
    const context: Record<string, string | number> = { requestId: randomUUID(), procedure: 'unknown', transport };
    try {
        const [routerName, ...procedurePath] = procedure.split('.');

        const router = (appRouter as any)[routerName];
        if (!router || !Object.prototype.hasOwnProperty.call(appRouter, routerName)) {
            throw new Error(`Router "${routerName}" not found`);
        }

        let current: any = router;
        for (const segment of procedurePath) {
            if (current && typeof current === 'object' && Object.prototype.hasOwnProperty.call(current, segment)) {
                current = current[segment];
            } else {
                throw new Error(`Procedure "${procedure}" not found`);
            }
        }

        const orpcData = current?.['~orpc'];

        if (!orpcData || typeof orpcData.handler !== 'function') {
            throw new Error(`"${procedure}" is not a procedure`);
        }

        context.procedure = procedure;
        // Only diagnostic enums and numeric type IDs, never whole inputs or outputs.
        if (['appointments.create', 'appointments.update', 'waitlist.add', 'waitlist.updateStatus', 'consultations.create', 'consultations.update'].includes(procedure)) {
            const payload = input?.updates ?? input;
            const typeId = payload?.consultation_type_id ?? payload?.payment?.consultation_type_id;
            if (typeof typeId === 'number' && Number.isSafeInteger(typeId) && typeId > 0) context.consultationTypeId = typeId;
            if (['booked', 'present', 'waiting', 'in_consultation', 'in_rehabilitation', 'completed', 'paid', 'creance', 'left', 'pending', 'abandoned'].includes(payload?.state ?? payload?.status)) {
                context.state = payload.state ?? payload.status;
            }
        }
        log.info('rpc.started', context);

        const result = await orpcData.handler({ input });
        const failed = result?.success === false;
        log.finish(failed ? 500 : 200, failed ? 'rpc.failed' : 'rpc.completed', startedAt, context);

        return {
            data: result,
            error: null,
        };
    } catch (error: any) {
        log.finish(500, 'rpc.failed', startedAt, context);
        return {
            data: null,
            error: {
                message: error.message || 'Unknown error',
                code: error.code || 'INTERNAL_ERROR',
            },
        };
    }
}
