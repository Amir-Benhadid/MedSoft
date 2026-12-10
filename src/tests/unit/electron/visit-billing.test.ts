import type { DatabaseSync as SQLiteDatabase } from 'node:sqlite';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { RecordVisitPaymentSchema } from '@/electron/db/schemas/visit-billing.schema';
import { getLocalISOString } from '@/electron/lib/time';

const context = vi.hoisted(() => ({ db: null as any, config: { appMode: 'both' } }));
vi.mock('@/electron/db/database.js', () => ({
    getDatabase: () => context.db,
    getConfig: () => context.config,
}));
vi.mock('@/electron/lib/broadcast.js', () => ({ broadcastChange: vi.fn() }));

import { ConsultationRepository } from '@/electron/db/repositories/consultation.repository';
import { InvoiceRepository } from '@/electron/db/repositories/invoice.repository';
import { AppointmentRepository } from '@/electron/db/repositories/appointment.repository';
import { WaitlistRepository } from '@/electron/db/repositories/waitlist.repository';
import { consultationsRouter } from '@/electron/orpc/routers/consultations.router';
import { migrateVisitBilling } from '@/electron/db/visit-workflow';
import { invoicesRouter } from '@/electron/orpc/routers/invoices.router';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

// Load Node's SQLite without asking the jsdom bundler to bundle a native module.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
let sqlite: SQLiteDatabase;
let today: string;
let now: string;

function consultation(id: string, date: string, status = 'pending', appointmentId: string | null = null) {
    sqlite.prepare(`INSERT INTO consultations (id, patient_id, date, status, appointment_id) VALUES (?, 'patient-1', ?, ?, ?)`)
        .run(id, date, status, appointmentId);
}

function appointment(id = 'visit-1', state = 'in_consultation') {
    sqlite.prepare(`INSERT INTO appointments (id, patient_id, start_time, end_time, state) VALUES (?, 'patient-1', ?, ?, ?)`)
        .run(id, `${today}T09:00:00`, `${today}T09:30:00`, state);
}

function invoice(id = 'invoice-1', consultationId = 'consult-1', paid = 0) {
    sqlite.prepare(`INSERT INTO invoices (id, consultation_id, patient_id, amount, total, paid, type, created_at, updated_at)
        VALUES (?, ?, 'patient-1', 2000, 2000, ?, 'standard', ?, ?)`)
        .run(id, consultationId, paid, now, now);
}

function payment(overrides = {}) {
    return {
        requestId: randomUUID(), invoiceId: 'invoice-1', consultationId: 'consult-1',
        patientId: 'patient-1', appointmentId: 'visit-1', amount: 500, ...overrides,
    };
}

beforeEach(() => {
    context.config.appMode = 'both';
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`PRAGMA foreign_keys = ON;
        CREATE TABLE migrations (name TEXT PRIMARY KEY);
        CREATE TABLE patients (id TEXT PRIMARY KEY, gen_ants TEXT, oph_ants TEXT, updated_at TEXT,
            name TEXT, surname TEXT, dob TEXT, phone_number TEXT, street TEXT, city TEXT);
        INSERT INTO patients (id) VALUES ('patient-1');
        CREATE TABLE consultations (id TEXT PRIMARY KEY, patient_id TEXT, date TEXT, type TEXT DEFAULT 'Consultation',
            status TEXT, exclude_from_stats INTEGER DEFAULT 0, appointment_id TEXT, waitlist_id TEXT,
            documents_data TEXT, prescription TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE appointments (id TEXT PRIMARY KEY, patient_id TEXT, start_time TEXT, end_time TEXT,
            state TEXT, updated_at TEXT, consultation_type_id INTEGER, arrived_at TEXT, title TEXT, type TEXT, notes TEXT, created_at TEXT);
        CREATE TABLE waitlist_entries (id TEXT PRIMARY KEY, patient_id TEXT, arrived_at TEXT, state TEXT,
            updated_at TEXT, consultation_type_id INTEGER, created_at TEXT);
        CREATE TABLE consultation_types (id INTEGER PRIMARY KEY, amount REAL);
        CREATE TABLE invoices (id TEXT PRIMARY KEY, consultation_id TEXT NOT NULL REFERENCES consultations(id),
            patient_id TEXT, amount REAL, total REAL, paid REAL, type TEXT, method TEXT,
            consultation_type_id INTEGER, created_at TEXT, updated_at TEXT);
    `);
    let transactionId = 0;
    context.db = {
        prepare: (sql: string) => sqlite.prepare(sql),
        exec: (sql: string) => sqlite.exec(sql),
        transaction: (fn: () => unknown) => {
            const run = () => {
                const name = `test_${++transactionId}`;
                sqlite.exec(`SAVEPOINT ${name}`);
                try {
                    const result = fn();
                    sqlite.exec(`RELEASE ${name}`);
                    return result;
                } catch (error) {
                    sqlite.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
                    throw error;
                }
            };
            return Object.assign(run, { immediate: run });
        },
    };
    now = getLocalISOString();
    today = now.split('T')[0];
    migrateVisitBilling(context.db);
});

afterEach(() => sqlite.close());

describe('LAN billing contract', () => {
    it('requires one scheduling source and rejects negative payments', () => {
        expect(RecordVisitPaymentSchema.safeParse(payment()).success).toBe(true);
        expect(RecordVisitPaymentSchema.safeParse(payment({ appointmentId: undefined })).success).toBe(false);
        expect(RecordVisitPaymentSchema.safeParse(payment({ waitlistId: 'wait-1' })).success).toBe(false);
        expect(RecordVisitPaymentSchema.safeParse(payment({ amount: -1 })).success).toBe(false);
    });

    it('upgrades legacy tables without changing invoices and can run twice', () => {
        consultation('old', now, 'completed');
        invoice('invoice-1', 'old', 500);
        sqlite.exec(`DELETE FROM migrations; DROP TABLE invoice_payments;
            DROP INDEX idx_consultations_appointment; DROP INDEX idx_consultations_waitlist;
            ALTER TABLE consultations DROP COLUMN appointment_id;
            ALTER TABLE consultations DROP COLUMN waitlist_id;`);
        migrateVisitBilling(context.db);
        migrateVisitBilling(context.db);
        expect(sqlite.prepare('PRAGMA table_info(consultations)').all().map(column => column.name)).toEqual(expect.arrayContaining(['appointment_id', 'waitlist_id']));
        expect(sqlite.prepare('SELECT total, paid FROM invoices').get()).toMatchObject({ total: 2000, paid: 500 });
        expect(sqlite.prepare('SELECT COUNT(*) AS count FROM migrations').get()).toMatchObject({ count: 1 });
    });

    it('preserves standalone secretary scheduling and cumulative payment updates', () => {
        context.config.appMode = 'secretary';
        appointment();
        consultation('consult-1', now);
        invoice();
        expect(new AppointmentRepository().update('visit-1', { state: 'completed' })).not.toBeNull();
        expect(new InvoiceRepository().update('invoice-1', { paid: 500 })).toBe(true);
    });

    it('rejects legacy LAN writes of cumulative payment balances', () => {
        consultation('consult-1', now, 'completed');
        invoice();
        expect(() => new InvoiceRepository().update('invoice-1', { paid: 500 })).toThrow(/mettre à jour/);
        expect(new InvoiceRepository().findById('invoice-1')?.paid).toBe(0);
    });
});

describe('consultation completion integrity', () => {
    it('does not complete today’s visit when saving a historical completed consultation', async () => {
        appointment();
        consultation('old', '2020-01-01T09:00:00', 'completed');
        await (consultationsRouter.update as any)['~orpc'].handler({ input: { id: 'old', updates: { status: 'completed' } } });
        expect(sqlite.prepare('SELECT state FROM appointments').get()).toMatchObject({ state: 'in_consultation' });
    });

    it('rolls back scheduling when creating the completion invoice fails', async () => {
        appointment();
        consultation('consult-1', now, 'pending', 'visit-1');
        sqlite.exec(`CREATE TRIGGER fail_invoice BEFORE INSERT ON invoices BEGIN SELECT RAISE(ABORT, 'test failure'); END;`);
        await expect((consultationsRouter.update as any)['~orpc'].handler({ input: {
            id: 'consult-1', updates: { status: 'completed', payment: { amount: 2000, type: 'standard' } },
        } })).rejects.toThrow();
        expect(sqlite.prepare('SELECT status FROM consultations').get()).toMatchObject({ status: 'pending' });
        expect(sqlite.prepare('SELECT state FROM appointments').get()).toMatchObject({ state: 'in_consultation' });
    });

    it('completes only the explicitly linked scheduling entry', () => {
        appointment();
        appointment('visit-2');
        consultation('consult-1', now, 'pending', 'visit-1');
        expect(new ConsultationRepository().update('consult-1', { status: 'completed', payment: { amount: 2000, type: 'standard' } })).toBe(true);
        expect(sqlite.prepare('SELECT state FROM appointments WHERE id = ?').get('visit-1')).toMatchObject({ state: 'completed' });
        expect(sqlite.prepare('SELECT state FROM appointments WHERE id = ?').get('visit-2')).toMatchObject({ state: 'in_consultation' });
    });

    it('never reassigns another consultation’s invoice or payments', () => {
        consultation('old', now, 'completed');
        consultation('consult-1', now);
        invoice('invoice-old', 'old', 500);
        expect(new ConsultationRepository().update('consult-1', { status: 'completed', payment: { amount: 3000, type: 'standard' } })).toBe(true);
        expect(sqlite.prepare('SELECT consultation_id, total, paid FROM invoices WHERE id = ?').get('invoice-old'))
            .toMatchObject({ consultation_id: 'old', total: 2000, paid: 500 });
        expect(sqlite.prepare('SELECT total, paid FROM invoices WHERE consultation_id = ?').get('consult-1'))
            .toMatchObject({ total: 3000, paid: 0 });
    });

    it('rejects direct appointment completion before clinical confirmation', () => {
        appointment();
        consultation('consult-1', now, 'pending', 'visit-1');
        expect(() => new AppointmentRepository().update('visit-1', { state: 'completed' })).toThrow();
    });

    it('rejects direct waitlist completion before clinical confirmation', () => {
        sqlite.prepare(`INSERT INTO waitlist_entries (id, patient_id, arrived_at, state) VALUES ('wait-1', 'patient-1', ?, 'in_consultation')`).run(now);
        consultation('consult-1', now);
        expect(() => new WaitlistRepository().updateStatus('wait-1', 'completed')).toThrow();
    });

    it('returns failure for a nonexistent consultation rather than pretending to save', () => {
        expect(new ConsultationRepository().update('missing', { status: 'completed' })).toBe(false);
    });

    it('links creation to the supplied visit and starts only that visit', () => {
        appointment('visit-1', 'present');
        appointment('visit-2', 'booked');
        const created = new ConsultationRepository().create({ patient_id: 'patient-1', date: now, status: 'pending', type: 'Consultation', exclude_from_stats: false, appointment_id: 'visit-1' });
        expect(created?.appointment_id).toBe('visit-1');
        expect(sqlite.prepare('SELECT state FROM appointments WHERE id = ?').get('visit-1')).toMatchObject({ state: 'in_consultation' });
        expect(sqlite.prepare('SELECT state FROM appointments WHERE id = ?').get('visit-2')).toMatchObject({ state: 'booked' });
        expect(sqlite.prepare('SELECT COUNT(*) AS count FROM invoices').get()).toMatchObject({ count: 0 });
    });

    it('rolls back visit startup when consultation creation fails', () => {
        appointment('visit-1', 'present');
        sqlite.exec(`CREATE TRIGGER fail_start BEFORE UPDATE ON appointments BEGIN SELECT RAISE(ABORT, 'test failure'); END;`);
        const created = new ConsultationRepository().create({ patient_id: 'patient-1', date: now, status: 'pending', type: 'Consultation', exclude_from_stats: false, appointment_id: 'visit-1' });
        expect(created).toBeNull();
        expect(sqlite.prepare('SELECT COUNT(*) AS count FROM consultations').get()).toMatchObject({ count: 0 });
        expect(sqlite.prepare('SELECT state FROM appointments').get()).toMatchObject({ state: 'present' });
    });

    it('does not start the visit when the secretary pre-fills clinical data', async () => {
        appointment('visit-1', 'present');
        const created = await (consultationsRouter.create as any)['~orpc'].handler({ input: {
            patient_id: 'patient-1', date: now, status: 'pending', type: 'Consultation', exclude_from_stats: false, start_visit: false,
        } });
        expect(created?.appointment_id).toBe('visit-1');
        expect(sqlite.prepare('SELECT state FROM appointments').get()).toMatchObject({ state: 'present' });
    });

    it('starts the linked visit when the doctor opens a pre-filled consultation', async () => {
        sqlite.prepare(`INSERT INTO waitlist_entries (id, patient_id, arrived_at, state) VALUES ('wait-1', 'patient-1', ?, 'waiting')`).run(now);
        consultation('consult-1', now);
        sqlite.prepare(`UPDATE consultations SET waitlist_id = 'wait-1'`).run();
        await (consultationsRouter.startVisit as any)['~orpc'].handler({ input: { id: 'consult-1' } });
        expect(sqlite.prepare('SELECT state FROM waitlist_entries').get()).toMatchObject({ state: 'in_consultation' });
    });

    it('does not move a finished visit back into consultation', () => {
        appointment('visit-1', 'paid');
        consultation('consult-1', now, 'pending', 'visit-1');
        new ConsultationRepository().startVisit('consult-1');
        expect(sqlite.prepare('SELECT state FROM appointments').get()).toMatchObject({ state: 'paid' });
    });
});

describe('atomic visit payments', () => {
    beforeEach(() => {
        appointment('visit-1', 'completed');
        consultation('consult-1', now, 'completed', 'visit-1');
        invoice();
    });

    it('adds two payments without accepting a stale client total', () => {
        const repo = new InvoiceRepository() as any;
        repo.recordVisitPayment(payment());
        repo.recordVisitPayment(payment({ amount: 700 }));
        expect(repo.findById('invoice-1').paid).toBe(1200);
        expect(sqlite.prepare('SELECT state FROM appointments').get()).toMatchObject({ state: 'creance' });
    });

    it('is idempotent after an uncertain response and rejects changed retries', () => {
        const repo = new InvoiceRepository() as any;
        const input = payment();
        repo.recordVisitPayment(input);
        repo.recordVisitPayment(input);
        expect(repo.findById('invoice-1').paid).toBe(500);
        expect(() => repo.recordVisitPayment({ ...input, amount: 700 })).toThrow();
    });

    it('atomically settles the invoice and linked visit', () => {
        const repo = new InvoiceRepository() as any;
        repo.recordVisitPayment(payment({ amount: 2000 }));
        expect(repo.findById('invoice-1').paid).toBe(2000);
        expect(sqlite.prepare('SELECT state FROM appointments').get()).toMatchObject({ state: 'paid' });
    });

    it('rejects payment for an old or unconfirmed consultation', () => {
        const repo = new InvoiceRepository() as any;
        sqlite.exec(`UPDATE consultations SET status = 'pending'`);
        expect(() => repo.recordVisitPayment(payment())).toThrow();
        sqlite.exec(`UPDATE consultations SET status = 'completed', date = '2020-01-01T09:00:00'`);
        expect(() => repo.recordVisitPayment(payment())).toThrow();
        expect(repo.findById('invoice-1').paid).toBe(0);
    });

    it('rejects wrong-patient, wrong-visit and excessive payments', () => {
        const repo = new InvoiceRepository() as any;
        appointment('visit-2', 'completed');
        expect(() => repo.recordVisitPayment(payment({ patientId: 'other' }))).toThrow();
        expect(() => repo.recordVisitPayment(payment({ appointmentId: 'visit-2' }))).toThrow();
        expect(() => repo.recordVisitPayment(payment({ amount: 2001 }))).toThrow();
        expect(repo.findById('invoice-1').paid).toBe(0);
    });

    it('rolls back money and the retry record when scheduling fails', () => {
        const repo = new InvoiceRepository() as any;
        sqlite.exec(`CREATE TRIGGER fail_scheduling BEFORE UPDATE ON appointments BEGIN SELECT RAISE(ABORT, 'test failure'); END;`);
        const input = payment();
        expect(() => repo.recordVisitPayment(input)).toThrow();
        expect(repo.findById('invoice-1').paid).toBe(0);
        sqlite.exec('DROP TRIGGER fail_scheduling');
        repo.recordVisitPayment(input);
        expect(repo.findById('invoice-1').paid).toBe(500);
    });

    it('settles a linked waitlist visit without changing another appointment', () => {
        sqlite.prepare(`INSERT INTO waitlist_entries (id, patient_id, arrived_at, state) VALUES ('wait-1', 'patient-1', ?, 'completed')`).run(now);
        sqlite.exec(`UPDATE consultations SET appointment_id = NULL, waitlist_id = 'wait-1'`);
        new InvoiceRepository().recordVisitPayment(payment({ appointmentId: undefined, waitlistId: 'wait-1', amount: 2000 }));
        expect(sqlite.prepare('SELECT state FROM waitlist_entries').get()).toMatchObject({ state: 'paid' });
        expect(sqlite.prepare('SELECT state FROM appointments').get()).toMatchObject({ state: 'completed' });
    });

    it('links an unambiguous legacy consultation during payment', () => {
        sqlite.exec('UPDATE consultations SET appointment_id = NULL');
        new InvoiceRepository().recordVisitPayment(payment());
        expect(sqlite.prepare('SELECT appointment_id FROM consultations').get()).toMatchObject({ appointment_id: 'visit-1' });
    });

    it('rejects ambiguous legacy visits without moving money', () => {
        appointment('visit-2', 'completed');
        sqlite.exec('UPDATE consultations SET appointment_id = NULL');
        expect(() => new InvoiceRepository().recordVisitPayment(payment())).toThrow();
        expect(new InvoiceRepository().findById('invoice-1')?.paid).toBe(0);
    });
});

describe('HTTP client coordination with real host handlers', () => {
    it('requires doctor completion, combines concurrent client receipts, and deduplicates retries', async () => {
        appointment();
        consultation('consult-1', now, 'pending', 'visit-1');
        const server = createServer(async (req, res) => {
            try {
                const chunks: Buffer[] = [];
                for await (const chunk of req) chunks.push(Buffer.from(chunk));
                const { procedure, input } = JSON.parse(Buffer.concat(chunks).toString());
                const handler = procedure === 'consultations.update' ? consultationsRouter.update : invoicesRouter.recordVisitPayment;
                const data = await (handler as any)['~orpc'].handler({ input });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ data }));
            } catch {
                res.writeHead(500).end();
            }
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const call = async (procedure: string, input: unknown) => {
            const response = await fetch(url, { method: 'POST', body: JSON.stringify({ procedure, input }) });
            expect(response.ok).toBe(true);
            return (await response.json()).data;
        };
        try {
            expect(await call('invoices.recordVisitPayment', payment())).toMatchObject({ success: false });
            expect(await call('consultations.update', { id: 'consult-1', updates: { status: 'completed', payment: { amount: 2000, type: 'standard' } } })).toMatchObject({ success: true });
            const bill = new InvoiceRepository().findByConsultationId('consult-1')!;
            const first = payment({ invoiceId: bill.id, amount: 500 });
            const second = payment({ invoiceId: bill.id, amount: 1500 });
            const results = await Promise.all([call('invoices.recordVisitPayment', first), call('invoices.recordVisitPayment', second)]);
            expect(results.every(result => result.success)).toBe(true);
            expect(await call('invoices.recordVisitPayment', first)).toMatchObject({ success: true, invoice: { paid: 2000 } });
            expect(sqlite.prepare('SELECT state FROM appointments').get()).toMatchObject({ state: 'paid' });
            expect(sqlite.prepare('SELECT COUNT(*) AS count FROM invoice_payments').get()).toMatchObject({ count: 2 });
        } finally {
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    });
});
