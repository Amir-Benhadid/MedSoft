import { act, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useFinishSheetLogic } from '@/ui/components/doctor/finish-sheet/useFinishSheetLogic';

const mocks = vi.hoisted(() => ({ invoice: vi.fn(), consultation: vi.fn(), appointments: vi.fn(), waitlist: vi.fn() }));
vi.mock('@/ui/lib/orpc/client', () => ({ orpcClient: {
    invoices: { getByConsultationId: mocks.invoice },
    consultations: { get: mocks.consultation },
    appointments: { list: mocks.appointments },
    waitlist: { list: mocks.waitlist },
} }));

const consultationTypes = [
    { id: 1, label: 'Consultation standard', amount: 2000, color: '', is_active: 1 },
    { id: 2, label: 'Contrôle', amount: 1000, color: '', is_active: 1 },
];

beforeEach(() => {
    vi.resetAllMocks();
    mocks.invoice.mockResolvedValue(null);
    mocks.consultation.mockResolvedValue({ id: 'c1', patient_id: 'p1', date: '2026-11-29T09:00:00', appointment_id: 'a1' });
    mocks.appointments.mockResolvedValue([{ id: 'a1', patient_id: 'p1', consultation_type_id: 2 }]);
    mocks.waitlist.mockResolvedValue([]);
});

function Wrapper({ children }: { children: React.ReactNode }) {
    const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const wrapper = Wrapper;

describe('finish confirmation persistence', () => {
    it.each(['appointment', 'waitlist'])('uses the secretary-selected %s type before an invoice exists', async (source) => {
        if (source === 'waitlist') {
            mocks.consultation.mockResolvedValue({ id: 'c1', patient_id: 'p1', date: '2026-11-29T09:00:00', waitlist_id: 'w1' });
            mocks.waitlist.mockResolvedValue([{ id: 'w1', patient_id: 'p1', consultation_type_id: 2 }]);
        }
        const { result } = renderHook(() => useFinishSheetLogic({
            isOpen: true, consultationId: 'c1', consultationStatus: 'pending', consultationTypes,
            onConfirm: vi.fn(), onClose: vi.fn(),
        }), { wrapper });
        await waitFor(() => expect(result.current.consultationTypeId).toBe('2'));
        expect(result.current.amount).toBe('');
        expect(result.current.status).toBeNull();
    });

    it('preserves the invoiced type and amount for a completed consultation', async () => {
        mocks.invoice.mockResolvedValue({ consultation_type_id: 2, amount: 750, type: 'standard' });
        const { result } = renderHook(() => useFinishSheetLogic({
            isOpen: true, consultationId: 'c1', consultationStatus: 'completed', consultationTypes,
            onConfirm: vi.fn(), onClose: vi.fn(),
        }), { wrapper });
        await waitFor(() => expect(result.current.amount).toBe(750));
        expect(result.current.consultationTypeId).toBe('2');
        expect(mocks.consultation).not.toHaveBeenCalled();
    });

    it.each([false, true])('only infers an unlinked legacy visit when unambiguous (ambiguous: %s)', async (ambiguous) => {
        mocks.consultation.mockResolvedValue({ id: 'c1', patient_id: 'p1', date: '2026-11-29T09:00:00' });
        if (ambiguous) mocks.waitlist.mockResolvedValue([{ id: 'w1', patient_id: 'p1', consultation_type_id: 1 }]);
        const { result } = renderHook(() => useFinishSheetLogic({
            isOpen: true, consultationId: 'c1', consultationTypes, onConfirm: vi.fn(), onClose: vi.fn(),
        }), { wrapper });
        await waitFor(() => expect(mocks.waitlist).toHaveBeenCalled());
        await waitFor(() => expect(result.current.consultationTypeId).toBe(ambiguous ? '1' : '2'));
    });

    it('resets to standard on reopening when the linked visit no longer has a selection', async () => {
        const { result, rerender } = renderHook(({ isOpen }) => useFinishSheetLogic({
            isOpen, consultationId: 'c1', consultationTypes, onConfirm: vi.fn(), onClose: vi.fn(),
        }), { wrapper, initialProps: { isOpen: true } });
        await waitFor(() => expect(result.current.consultationTypeId).toBe('2'));
        rerender({ isOpen: false });
        mocks.appointments.mockResolvedValue([{ id: 'a1', patient_id: 'p1' }]);
        rerender({ isOpen: true });
        await waitFor(() => expect(mocks.appointments).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(result.current.consultationTypeId).toBe('1'));
    });

    it('keeps confirmation details open after a failed save', async () => {
        const onClose = vi.fn();
        const onConfirm = vi.fn().mockRejectedValue(new Error('host unavailable'));
        const { result } = renderHook(() => useFinishSheetLogic({
            isOpen: true, consultationTypes: [], onConfirm, onClose,
        }), { wrapper });
        await waitFor(() => expect(result.current.status).toBeNull());
        act(() => { result.current.setStatus('standard'); result.current.setAmount(2000); });
        await act(async () => { await result.current.handleConfirm(); });
        expect(onClose).not.toHaveBeenCalled();
        expect(result.current.amount).toBe(2000);
    });

    it('waits for the host before closing and ignores double confirmation', async () => {
        let resolve!: () => void;
        const onConfirm = vi.fn(() => new Promise<void>(done => { resolve = done; }));
        const onClose = vi.fn();
        const { result } = renderHook(() => useFinishSheetLogic({ isOpen: true, consultationTypes: [], onConfirm, onClose }), { wrapper });
        act(() => { result.current.setStatus('gratuit'); });
        let pending: unknown;
        act(() => { pending = result.current.handleConfirm(); result.current.handleConfirm(); });
        expect(onClose).not.toHaveBeenCalled();
        expect(onConfirm).toHaveBeenCalledTimes(1);
        await act(async () => { resolve(); await pending; });
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
