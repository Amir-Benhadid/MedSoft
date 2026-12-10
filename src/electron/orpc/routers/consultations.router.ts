/**
 * Consultations Router
 * 
 * Provides ORPC endpoints for managing medical consultations, including
 * listing consultations by patient, creating new consultations, and updating
 * existing consultation data.
 */

import { os } from '@orpc/server';
import { z } from 'zod';
import { ConsultationRepository } from '../../db/repositories/consultation.repository.js';
import { CreateConsultationSchema } from '../../db/schemas/consultation.schema.js';
import { broadcastChange } from '../../lib/broadcast.js';

export const consultationsRouter = os.router({
    /**
     * Lists all consultations for a specific patient.
     *
     * @param input.patientId - Patient ID
     * @returns Array of consultations for the patient
     */
    listByPatient: os
        .input(z.object({ patientId: z.string() }))
        .handler(async ({ input }) => {
            const repo = new ConsultationRepository();
            return repo.findAllByPatientId(input.patientId);
        }),

    /**
     * Gets a consultation by ID.
     *
     * @param input.id - Consultation ID
     * @returns Consultation record
     * @throws Error if consultation not found
     */
    get: os
        .input(z.object({ id: z.string() }))
        .handler(async ({ input }) => {
            const repo = new ConsultationRepository();
            const consultation = repo.findById(input.id);
            if (!consultation) {
                throw new Error('Consultation not found');
            }
            return consultation;
        }),

    /**
     * Creates a new consultation with all related data.
     *
     * @param input - Consultation creation data
     * @returns Created consultation or null if patient doesn't exist
     */
    create: os
        .input(CreateConsultationSchema)
        .handler(async ({ input }) => {
            const repo = new ConsultationRepository();
            const result = repo.create(input);
            if (!result) throw new Error('Échec de la création de la consultation.');
            if (result) {
                broadcastChange('consultations', result.id);
                broadcastChange('appointments');
                broadcastChange('waitlist');
                if (input.payment) broadcastChange('invoices');
            }
            return result;
        }),

    /**
     * Moves the visit linked to a pending consultation into consultation.
     *
     * @param input.id - Consultation ID
     * @returns Whether the visit state changed
     */
    startVisit: os
        .input(z.object({ id: z.string() }))
        .handler(async ({ input }) => {
            const started = new ConsultationRepository().startVisit(input.id);
            if (started) {
                broadcastChange('appointments');
                broadcastChange('waitlist');
            }
            return { started };
        }),

    /**
     * Updates an existing consultation.
     *
     * @param input.id - Consultation ID
     * @param input.updates - Partial consultation data to update
     * @returns Success indicator
     */
    update: os
        .input(
            z.object({
                id: z.string(),
                updates: CreateConsultationSchema.partial(),
            })
        )
        .handler(async ({ input }) => {
            const repo = new ConsultationRepository();

            // --- AUDIT LOGGING ---
            const currentData = repo.findById(input.id);
            if (currentData) {
                try {
                    const db = (await import('../../db/database.js')).getDatabase();
                    const hasSnapshotsTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='consultation_snapshots'").get();
                    if (hasSnapshotsTable) {
                        db.prepare(`
                            INSERT INTO consultation_snapshots (consultation_id, snapshot_data, snapshot_type)
                            VALUES (?, ?, ?)
                        `).run(
                            input.id,
                            JSON.stringify(currentData),
                            input.updates.status === 'completed' && currentData.status !== 'completed'
                                ? 'completion'
                                : input.updates.status === 'abandoned' ? 'abandonment' : 'auto_save'
                        );
                    }
                } catch(e) {
                    console.warn("Could not save snapshot", e);
                }
            }
            // ---------------------

            const success = repo.update(input.id, input.updates);
            if (!success) throw new Error('Échec de la sauvegarde de la consultation.');
            if (success) {
                broadcastChange('consultations', input.id);
                if (input.updates.status === 'abandoned' || input.updates.status === 'completed') {
                    broadcastChange('appointments');
                    broadcastChange('waitlist');
                }
                if (input.updates.payment) {
                    broadcastChange('invoices');
                    broadcastChange('appointments');
                    broadcastChange('waitlist');
                }
            }
            return { success };
        }),
});
