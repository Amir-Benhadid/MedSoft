import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '@/electron/orpc/services/auth.service';

let storedPin: string | undefined;

const db = {
    prepare: vi.fn((query: string) => ({
        get: vi.fn(() => query.startsWith('SELECT') && storedPin ? { value: storedPin } : undefined),
        run: vi.fn((_key: string, value: string) => {
            storedPin = value;
        }),
    })),
};

vi.mock('@/electron/db/database.js', () => ({
    getDatabase: () => db,
}));

describe('AuthService', () => {
    beforeEach(() => {
        storedPin = undefined;
        db.prepare.mockClear();
    });

    it('stores a bcrypt hash and verifies the configured PIN', async () => {
        const service = new AuthService();

        await service.updatePin('2468');

        expect(storedPin).toMatch(/^\$2[aby]\$/);
        expect(storedPin).not.toBe('2468');
        await expect(service.verifyPin('2468')).resolves.toBe(true);
        await expect(service.verifyPin('0000')).resolves.toBe(false);
    });

    it('upgrades a legacy plaintext PIN after successful verification', async () => {
        storedPin = '2468';
        const service = new AuthService();

        await expect(service.verifyPin('2468')).resolves.toBe(true);

        expect(storedPin).toMatch(/^\$2[aby]\$/);
    });

    it('does not accept a default PIN when no PIN is configured', async () => {
        const service = new AuthService();

        await expect(service.verifyPin('1234')).resolves.toBe(false);
        await expect(service.hasPin()).resolves.toBe(false);
    });
});
