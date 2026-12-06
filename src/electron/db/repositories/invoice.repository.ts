/**
 * Invoice Repository
 * 
 * Provides database operations for managing invoices related to consultations.
 * Handles payment tracking, invoice creation, and payment status updates.
 */

import { getDatabase, getConfig } from '../database.js';
import { z } from 'zod';
import { getLocalISOString } from '../../lib/time.js';
import { RecordVisitPaymentSchema, VisitPaymentRejected, type RecordVisitPaymentInput } from '../schemas/visit-billing.schema.js';
import { findSchedulingVisit, linkConsultationVisit, updateSchedulingVisit, type ConsultationVisit } from '../visit-workflow.js';

export const InvoiceSchema = z.object({
    id: z.string(),
    consultation_id: z.string(),
    patient_id: z.string().nullable().optional(), // Added for direct linkage
    amount: z.number(),
    total: z.number(),
    paid: z.number(),
    type: z.string().nullable(),
    method: z.string().nullable().optional(),
    consultation_type_id: z.number().nullable().optional(),
    created_at: z.string(),
    updated_at: z.string(),
});

export type Invoice = z.infer<typeof InvoiceSchema>;

export const OutstandingInvoiceSummarySchema = z.object({
    patient_id: z.string(),
    totalOutstanding: z.number(),
    invoiceCount: z.number(),
    invoices: z.array(z.object({
        id: z.string(),
        consultation_id: z.string(),
        created_at: z.string(),
        total: z.number(),
        paid: z.number(),
        remaining: z.number(),
        type: z.string().nullable(),
    })),
});

export type OutstandingInvoiceSummary = z.infer<typeof OutstandingInvoiceSummarySchema>;

/**
 * Repository for managing invoice data.
 */
export class InvoiceRepository {
    private get db() {
        return getDatabase();
    }

    constructor() {
        this.ensureTableExists();
    }

    /**
     * Ensures the invoices table exists (fallback check).
     * Primary schema management is handled by database.ts migrations.
     */
    private ensureTableExists() {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS invoices (
                id TEXT PRIMARY KEY,
                consultation_id TEXT NOT NULL,
                patient_id TEXT,
                amount REAL NOT NULL,
                total REAL NOT NULL,
                paid REAL NOT NULL,
                type TEXT NOT NULL,
                method TEXT DEFAULT 'cash',
                consultation_type_id INTEGER,
                created_at TEXT,
                updated_at TEXT,
                FOREIGN KEY (consultation_id) REFERENCES consultations(id)
            )
        `);
    }

    /**
     * Finds an invoice by consultation ID.
     *
     * @param consultationId - Consultation ID
     * @returns Invoice or null if not found
     */
    findByConsultationId(consultationId: string): Invoice | null {
        const row = this.db.prepare('SELECT * FROM invoices WHERE consultation_id = ?').get(consultationId);
        if (!row) return null;
        return InvoiceSchema.parse(row);
    }

    /**
     * Finds an invoice by ID.
     *
     * @param id - Invoice ID
     * @returns Invoice or null if not found
     */
    findById(id: string): Invoice | null {
        const row = this.db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
        if (!row) return null;
        return InvoiceSchema.parse(row);
    }

    /**
     * Finds invoices by Patient ID.
     *
     * @param patientId - Patient ID
     * @returns Array of Invoices
     */
    findByPatientId(patientId: string): Invoice[] {
        // Find all invoices linked to this patient's consultations, or directly on the invoice
        const rows = this.db.prepare(`
            SELECT DISTINCT i.* 
            FROM invoices i 
            LEFT JOIN consultations c ON i.consultation_id = c.id 
            WHERE i.patient_id = ? OR c.patient_id = ?
            ORDER BY i.created_at DESC
        `).all(patientId, patientId);
        return rows.map(r => InvoiceSchema.parse(r));
    }

    getOutstandingSummaryByPatientId(patientId: string, excludeConsultationId?: string): OutstandingInvoiceSummary {
        const rows = this.db.prepare(`
            SELECT DISTINCT i.*
            FROM invoices i
            LEFT JOIN consultations c ON i.consultation_id = c.id
            WHERE (i.patient_id = ? OR c.patient_id = ?)
              AND i.paid < i.total
              AND (? IS NULL OR i.consultation_id != ?)
            ORDER BY i.created_at DESC
        `).all(patientId, patientId, excludeConsultationId || null, excludeConsultationId || null) as any[];

        const invoices = rows.map((row) => {
            const parsed = InvoiceSchema.parse(row);
            return {
                id: parsed.id,
                consultation_id: parsed.consultation_id,
                created_at: parsed.created_at,
                total: parsed.total,
                paid: parsed.paid,
                remaining: Math.max(0, parsed.total - parsed.paid),
                type: parsed.type,
            };
        });

        return OutstandingInvoiceSummarySchema.parse({
            patient_id: patientId,
            totalOutstanding: invoices.reduce((sum, invoice) => sum + invoice.remaining, 0),
            invoiceCount: invoices.length,
            invoices,
        });
    }

    /**
     * Updates an invoice by ID.
     *
     * @param id - Invoice ID
     * @param updates - Partial invoice data to update
     * @returns True if update was successful, false otherwise
     */
    update(id: string, updates: Partial<Invoice>): boolean {
        // Older LAN clients must upgrade rather than overwrite concurrent receipts.
        if (updates.paid !== undefined && getConfig().appMode !== 'secretary') {
            throw new Error('Veuillez mettre à jour le client et utiliser l’encaissement par rendez-vous.');
        }
        const sets: string[] = [];
        const values: any[] = [];
        const now = getLocalISOString();

        if (updates.paid !== undefined) { sets.push('paid = ?'); values.push(updates.paid); }
        if (updates.method) { sets.push('method = ?'); values.push(updates.method); }
        if (updates.patient_id !== undefined) { sets.push('patient_id = ?'); values.push(updates.patient_id); }

        sets.push('updated_at = ?');
        values.push(now);

        const query = `UPDATE invoices SET ${sets.join(', ')} WHERE id = ?`;
        values.push(id);

        try {
            const info = this.db.prepare(query).run(...values);
            return info.changes > 0;
        } catch (error) {
            console.error('Failed to update invoice:', error);
            return false;
        }
    }

    /**
     * Marks an invoice as fully paid.
     *
     * @param id - Invoice ID
     * @returns True if update was successful, false if invoice not found
     */
    markAsPaid(id: string): boolean {
        const invoice = this.findById(id);
        if (!invoice) return false;
        return this.update(id, { paid: invoice.total });
    }

    recordVisitPayment(rawInput: RecordVisitPaymentInput) {
        const input = RecordVisitPaymentSchema.parse(rawInput);
        return this.db.transaction(() => {
            const previous = this.db.prepare('SELECT * FROM invoice_payments WHERE request_id = ?').get(input.requestId) as any;
            if (previous) {
                if (previous.invoice_id !== input.invoiceId || previous.consultation_id !== input.consultationId
                    || previous.patient_id !== input.patientId || previous.amount !== input.amount
                    || previous.appointment_id !== (input.appointmentId ?? null) || previous.waitlist_id !== (input.waitlistId ?? null)) {
                    throw new VisitPaymentRejected('Cette référence de paiement a déjà été utilisée.');
                }
                const invoice = this.findById(input.invoiceId);
                if (!invoice) throw new VisitPaymentRejected('Facture introuvable.');
                return { success: true as const, invoice, state: invoice.paid >= invoice.total ? 'paid' as const : 'creance' as const };
            }

            const consultation = this.db.prepare('SELECT * FROM consultations WHERE id = ?').get(input.consultationId) as
                (ConsultationVisit & { status: string; exclude_from_stats: number }) | undefined;
            if (!consultation || consultation.patient_id !== input.patientId || consultation.status !== 'completed'
                || consultation.exclude_from_stats || consultation.date.split('T')[0] !== getLocalISOString().split('T')[0]) {
                throw new VisitPaymentRejected('Une consultation du jour confirmée par le médecin est requise.');
            }
            const invoice = this.findById(input.invoiceId);
            if (!invoice || invoice.consultation_id !== consultation.id || (invoice.patient_id && invoice.patient_id !== input.patientId)) {
                throw new VisitPaymentRejected('La facture ne correspond pas à cette consultation.');
            }
            let visit;
            try {
                visit = findSchedulingVisit(this.db, consultation);
            } catch {
                throw new VisitPaymentRejected('Le rendez-vous doit être lié explicitement à cette consultation.');
            }
            if (!visit || (visit.source === 'appointment' ? visit.id !== input.appointmentId : visit.id !== input.waitlistId)
                || !['completed', 'creance', 'paid'].includes(visit.state)) {
                throw new VisitPaymentRejected('Le rendez-vous ne correspond pas à cette consultation confirmée.');
            }
            if (!Number.isFinite(invoice.total) || !Number.isFinite(invoice.paid) || input.amount > Math.max(0, invoice.total - invoice.paid)) {
                throw new VisitPaymentRejected('Le montant dépasse le solde restant. Actualisez la facture.');
            }

            const now = getLocalISOString();
            this.db.prepare(`INSERT INTO invoice_payments
                (request_id, invoice_id, consultation_id, patient_id, appointment_id, waitlist_id, amount, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
                .run(input.requestId, input.invoiceId, input.consultationId, input.patientId,
                    input.appointmentId ?? null, input.waitlistId ?? null, input.amount, now);
            this.db.prepare('UPDATE invoices SET paid = paid + ?, updated_at = ? WHERE id = ?').run(input.amount, now, input.invoiceId);
            const updated = this.findById(input.invoiceId)!;
            const state = updated.paid >= updated.total ? 'paid' as const : 'creance' as const;
            linkConsultationVisit(this.db, consultation, visit);
            updateSchedulingVisit(this.db, visit, state);
            return { success: true as const, invoice: updated, state };
        }).immediate();
    }

    /**
     * Counts invoices with pending payments (paid < total).
     *
     * @returns Number of pending invoices
     */
    countPending(): number {
        const result = this.db.prepare('SELECT COUNT(*) as count FROM invoices WHERE paid < total').get() as { count: number };
        return result.count;
    }
}
