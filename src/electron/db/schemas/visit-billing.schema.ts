import { z } from 'zod';

// Shared with the renderer; keep this schema free of Electron/Node imports.
// LAN checkout identifies a visit, never just a patient or a cached paid total.
export const RecordVisitPaymentSchema = z.object({
    requestId: z.string().uuid(),
    invoiceId: z.string().min(1),
    consultationId: z.string().min(1),
    patientId: z.string().min(1),
    appointmentId: z.string().min(1).optional(),
    waitlistId: z.string().min(1).optional(),
    amount: z.number().finite().nonnegative(),
}).refine(input => Boolean(input.appointmentId) !== Boolean(input.waitlistId), {
    message: 'Exactly one appointment or waitlist entry is required',
});

export type RecordVisitPaymentInput = z.infer<typeof RecordVisitPaymentSchema>;

/** A validation rejection is safe to correct; transport/storage failures need a same-ID retry. */
export class VisitPaymentRejected extends Error {}
