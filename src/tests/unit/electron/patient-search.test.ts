import type { DatabaseSync as SQLiteDatabase } from 'node:sqlite';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const context = vi.hoisted(() => ({ db: null as any }));
vi.mock('@/electron/db/database.js', () => ({ getDatabase: () => context.db }));

import { PatientRepository } from '@/electron/db/repositories/patient.repository';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
let sqlite: SQLiteDatabase;
const repository = new PatientRepository();

// Match the existing one-edit, word-based fuzzy filter in the database setup.
// SQLite executes the repository's real query, including ranking and LIMIT.
function fuzzyContains(text: unknown, pattern: unknown, distance: unknown): number {
    if (!text || !pattern) return 0;
    const value = String(text).toLowerCase();
    const token = String(pattern).toLowerCase();
    if (value.includes(token)) return 1;
    if (token.length < 3) return 0;
    return Number(value.split(/[\s,.-]+/).some(word => {
        let previous = Array.from({ length: token.length + 1 }, (_, i) => i);
        for (let i = 0; i < word.length; i++) {
            const current = [i + 1];
            for (let j = 0; j < token.length; j++) {
                current.push(Math.min(current[j] + 1, previous[j + 1] + 1,
                    previous[j] + Number(word[i] !== token[j])));
            }
            previous = current;
        }
        return previous[token.length] <= Number(distance);
    }));
}

function patient(id: string, name: string, surname: string, details: { phone?: string; city?: string; dob?: string } = {}) {
    sqlite.prepare('INSERT INTO patients (id, name, surname, phone_number, city, dob) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, name, surname, details.phone ?? null, details.city ?? null, details.dob ?? null);
}

function ids(term: string) {
    return repository.search(term).map(patient => patient.id);
}

beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`CREATE TABLE patients (
        id TEXT PRIMARY KEY, name TEXT, surname TEXT, phone_number TEXT,
        city TEXT, street TEXT, dob TEXT, oph_ants TEXT, gen_ants TEXT,
        created_at TEXT, updated_at TEXT
    )`);
    sqlite.function('fuzzy_contains', fuzzyContains);
    context.db = { prepare: (sql: string) => sqlite.prepare(sql) };
});

afterEach(() => sqlite.close());

describe('patient search relevance for appointment and waitlist lookup', () => {
    it('ranks exact names, prefixes, and substrings before fuzzy matches', () => {
        patient('fuzzy', 'John', 'Alpha');
        patient('substring', 'Dijon', 'Bravo');
        patient('prefix', 'Jonathan', 'Charlie');
        patient('exact', 'Jon', 'Zulu');

        expect(ids('Jon')).toEqual(['exact', 'prefix', 'substring', 'fuzzy']);
    });

    it('also prioritizes exact surnames', () => {
        patient('fuzzy', 'Alice', 'John');
        patient('exact', 'Zoe', 'Jon');

        expect(ids('Jon')).toEqual(['exact', 'fuzzy']);
    });

    it('ranks all tokens regardless of first-name/surname input order', () => {
        patient('fuzzy', 'John', 'Smith');
        patient('exact', 'Jon', 'Smith');
        patient('other', 'Jon', 'Zulu');

        expect(ids('Jon Smith')).toEqual(['exact', 'fuzzy']);
        expect(ids('Smith Jon')).toEqual(['exact', 'fuzzy']);
    });

    it('ranks before applying the 50-result limit', () => {
        for (let i = 0; i < 60; i++) patient(`fuzzy-${i}`, 'John', `Alpha${i}`);
        patient('exact', 'Jon', 'Zulu');

        const results = repository.search('Jon');
        expect(results).toHaveLength(50);
        expect(results[0].id).toBe('exact');
        expect(results[0]).toMatchObject({ duplicate_count: 0, duplicate_candidates: [] });
    });

    it('ignores case and surrounding whitespace', () => {
        patient('fuzzy', 'John', 'Alpha');
        patient('exact', 'Jon', 'Zulu');

        expect(ids('  jON  ')).toEqual(['exact', 'fuzzy']);
    });

    it('uses alphabetical order to break relevance ties', () => {
        patient('zulu', 'Jon', 'Zulu');
        patient('alpha', 'Jon', 'Alpha');

        expect(ids('Jon')).toEqual(['alpha', 'zulu']);
    });

    it('preserves phone, city, date and combined searches', () => {
        patient('match', 'Jon', 'Zulu', { phone: '0555123456', city: 'Oran', dob: '1990-10-29' });
        patient('other', 'Alice', 'Alpha', { city: 'Alger', dob: '1985-02-01' });

        for (const term of ['0555123456', 'Oran', '1990', '29/10', 'octobre', 'Jon Oran']) {
            expect(ids(term)).toEqual(['match']);
        }
    });

    it('prioritizes name matches over incidental address matches', () => {
        patient('city', 'Alice', 'Alpha', { city: 'Jon' });
        patient('name', 'Jon', 'Zulu');

        expect(ids('Jon')).toEqual(['name', 'city']);
    });

    it('keeps search text literal and parameterized', () => {
        patient('literal', "O'Neil", 'Zulu');
        patient('other', 'Alice', 'Alpha');

        expect(ids("O'Neil")).toEqual(['literal']);
        expect(ids("' OR 1=1 --")).toEqual([]);
    });

    it('returns no results for an empty or whitespace-only search', () => {
        patient('patient', 'Jon', 'Zulu');

        expect(ids('')).toEqual([]);
        expect(ids('   ')).toEqual([]);
    });
});
