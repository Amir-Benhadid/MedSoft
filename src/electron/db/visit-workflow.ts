import type Database from 'better-sqlite3';
import { getLocalISOString } from '../lib/time.js';

export interface ConsultationVisit {
    id?: string;
    patient_id: string;
    date: string;
    appointment_id?: string | null;
    waitlist_id?: string | null;
}

export interface SchedulingVisit {
    id: string;
    source: 'appointment' | 'waitlist';
    patient_id: string;
    day: string;
    state: string;
}

/** Additive migration: old clients can still read the original columns. */
export function migrateVisitBilling(db: Database.Database) {
    const name = '010_visit_billing_integrity';
    if (db.prepare('SELECT 1 FROM migrations WHERE name = ?').get(name)) return;
    db.transaction(() => {
        const hasConsultations = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='consultations'").get();
        if (hasConsultations) {
            const columns = db.prepare('PRAGMA table_info(consultations)').all() as { name: string }[];
            if (!columns.some(column => column.name === 'appointment_id')) {
                db.exec('ALTER TABLE consultations ADD COLUMN appointment_id TEXT');
            }
            if (!columns.some(column => column.name === 'waitlist_id')) {
                db.exec('ALTER TABLE consultations ADD COLUMN waitlist_id TEXT');
            }
            db.exec(`CREATE INDEX IF NOT EXISTS idx_consultations_appointment ON consultations(appointment_id);
                CREATE INDEX IF NOT EXISTS idx_consultations_waitlist ON consultations(waitlist_id);`);
        }
        db.exec(`CREATE TABLE IF NOT EXISTS invoice_payments (
            request_id TEXT PRIMARY KEY,
            invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
            consultation_id TEXT NOT NULL,
            patient_id TEXT NOT NULL,
            appointment_id TEXT,
            waitlist_id TEXT,
            amount REAL NOT NULL CHECK (amount >= 0),
            created_at TEXT NOT NULL,
            CHECK ((appointment_id IS NULL) != (waitlist_id IS NULL))
        );
        CREATE INDEX IF NOT EXISTS idx_invoice_payments_invoice ON invoice_payments(invoice_id);`);
        db.prepare('INSERT INTO migrations (name) VALUES (?)').run(name);
    })();
}

export function findSchedulingVisit(db: Database.Database, consultation: ConsultationVisit): SchedulingVisit | undefined {
    if (consultation.appointment_id && consultation.waitlist_id) throw new Error('Ambiguous consultation visit');
    const day = consultation.date.split('T')[0];
    const visits = db.prepare(`
        SELECT id, 'appointment' AS source, patient_id, substr(start_time, 1, 10) AS day, state
        FROM appointments WHERE patient_id = ? AND start_time LIKE ? AND state != 'left'
        UNION ALL
        SELECT id, 'waitlist' AS source, patient_id, substr(arrived_at, 1, 10) AS day, state
        FROM waitlist_entries WHERE patient_id = ? AND arrived_at LIKE ? AND state != 'left'
    `).all(consultation.patient_id, `${day}%`, consultation.patient_id, `${day}%`) as SchedulingVisit[];

    if (consultation.appointment_id || consultation.waitlist_id) {
        const visit = visits.find(entry => consultation.appointment_id
            ? entry.source === 'appointment' && entry.id === consultation.appointment_id
            : entry.source === 'waitlist' && entry.id === consultation.waitlist_id);
        if (!visit) throw new Error('Visit does not match the consultation patient and date');
        return visit;
    }
    // Legacy consultations have no visit ID. Never guess between multiple visits.
    if (visits.length > 1) throw new Error('Multiple visits found; an explicit consultation visit is required');
    return visits[0];
}

export function linkConsultationVisit(db: Database.Database, consultation: ConsultationVisit, visit?: SchedulingVisit) {
    if (!consultation.id || !visit) return;
    db.prepare('UPDATE consultations SET appointment_id = ?, waitlist_id = ? WHERE id = ?').run(
        visit.source === 'appointment' ? visit.id : null,
        visit.source === 'waitlist' ? visit.id : null,
        consultation.id,
    );
}

export function updateSchedulingVisit(db: Database.Database, visit: SchedulingVisit, state: string) {
    const table = visit.source === 'appointment' ? 'appointments' : 'waitlist_entries';
    const result = db.prepare(`UPDATE ${table} SET state = ?, updated_at = ? WHERE id = ?`).run(state, getLocalISOString(), visit.id);
    if (!result.changes) throw new Error('Visit not found');
}

/** Generic scheduling endpoints cannot bypass clinical confirmation or payment. */
export function assertSchedulingCompletion(db: Database.Database, source: SchedulingVisit['source'], id: string, state?: string) {
    if (!state || !['completed', 'paid', 'creance'].includes(state)) return;
    const table = source === 'appointment' ? 'appointments' : 'waitlist_entries';
    const dateColumn = source === 'appointment' ? 'start_time' : 'arrived_at';
    const visit = db.prepare(`SELECT patient_id, ${dateColumn} AS date FROM ${table} WHERE id = ?`).get(id) as { patient_id: string; date: string } | undefined;
    if (!visit) throw new Error('Visit not found');
    const consultations = db.prepare(`SELECT * FROM consultations
        WHERE patient_id = ? AND date LIKE ? AND status = 'completed' AND COALESCE(exclude_from_stats, 0) = 0`)
        .all(visit.patient_id, `${visit.date.split('T')[0]}%`) as ConsultationVisit[];
    const confirmed = consultations.find(consultation => {
        const linked = findSchedulingVisit(db, consultation);
        return linked?.id === id && linked.source === source;
    });
    if (!confirmed) throw new Error('La consultation doit être confirmée par le médecin avant l’encaissement.');
    const invoice = db.prepare('SELECT total, paid FROM invoices WHERE consultation_id = ?').get(confirmed.id) as { total: number; paid: number } | undefined;
    const expectedState = invoice && invoice.paid >= invoice.total ? 'paid' : invoice && invoice.paid > 0 ? 'creance' : 'completed';
    if (state !== expectedState) throw new Error('Le statut du rendez-vous doit correspondre au paiement enregistré.');
}
