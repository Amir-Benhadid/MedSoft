import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useSecretaryPaymentLogic } from '@/ui/components/secretary/workflow/useSecretaryPaymentLogic';
import { getLocalISOString } from '@/ui/lib/time';

const mocks = vi.hoisted(() => ({
    list: vi.fn(), getInvoice: vi.fn(), record: vi.fn(), create: vi.fn(), update: vi.fn(),
    updateInvoice: vi.fn(), updateAppointment: vi.fn(), toast: vi.fn(), close: vi.fn(),
}));
vi.mock('@/ui/lib/orpc/client', () => ({ orpcClient: {
    consultations: { listByPatient: mocks.list, create: mocks.create, update: mocks.update },
    invoices: { getByConsultationId: mocks.getInvoice, recordVisitPayment: mocks.record, update: mocks.updateInvoice },
    appointments: { update: mocks.updateAppointment },
} }));
vi.mock('@/ui/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/ui/hooks/useConsultationTypes', () => ({ useConsultationTypes: () => ({ data: [] }) }));

function setup() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const hook = renderHook(({ isOpen }) => useSecretaryPaymentLogic({
        patientId: 'patient-1', appointmentId: 'visit-1', isOpen, onClose: mocks.close,
    }), { wrapper, initialProps: { isOpen: true } });
    return { ...hook, client };
}

beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    mocks.list.mockResolvedValue([{ id: 'consult-1', patient_id: 'patient-1', date: getLocalISOString(), status: 'completed', appointment_id: 'visit-1' }]);
    mocks.getInvoice.mockResolvedValue({ id: 'invoice-1', amount: 2000, total: 2000, paid: 0 });
    mocks.record.mockResolvedValue({ success: true, state: 'paid' });
});

describe('LAN secretary checkout', () => {
    it('does not use historical consultations or create a new clinical completion at checkout', async () => {
        mocks.list.mockResolvedValue([{ id: 'old', date: '2020-01-01T09:00:00', status: 'completed' }]);
        const { result } = setup();
        await waitFor(() => expect(result.current.isLoading).toBe(false));
        expect(result.current.latestConsultation).toBeUndefined();
        await act(async () => { await expect(result.current.payMutation.mutateAsync()).rejects.toThrow(); });
        expect(mocks.create).not.toHaveBeenCalled();
        expect(mocks.update).not.toHaveBeenCalled();
        expect(mocks.updateAppointment).not.toHaveBeenCalled();
    });

    it('requires doctor confirmation before accepting payment', async () => {
        mocks.list.mockResolvedValue([{ id: 'consult-1', date: getLocalISOString(), status: 'pending' }]);
        const { result } = setup();
        await waitFor(() => expect(result.current.isLoading).toBe(false));
        await act(async () => { await expect(result.current.payMutation.mutateAsync()).rejects.toThrow(); });
        expect(mocks.record).not.toHaveBeenCalled();
        expect(mocks.update).not.toHaveBeenCalled();
    });

    it('uses one atomic host call with visit identity and an incremental payment', async () => {
        const { result } = setup();
        await waitFor(() => expect(result.current.invoice?.id).toBe('invoice-1'));
        act(() => result.current.setAmountToPay(500));
        await act(async () => { await result.current.payMutation.mutateAsync(); });
        expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({
            patientId: 'patient-1', consultationId: 'consult-1', invoiceId: 'invoice-1',
            appointmentId: 'visit-1', amount: 500, requestId: expect.any(String),
        }));
        expect(mocks.updateInvoice).not.toHaveBeenCalled();
        expect(mocks.updateAppointment).not.toHaveBeenCalled();
    });

    it('retains the sheet and reuses the request ID when retrying an uncertain network response', async () => {
        mocks.record.mockRejectedValueOnce(new Error('connection lost'));
        const { result } = setup();
        await waitFor(() => expect(result.current.invoice?.id).toBe('invoice-1'));
        await act(async () => { await expect(result.current.payMutation.mutateAsync()).rejects.toThrow(); });
        expect(mocks.close).not.toHaveBeenCalled();
        await act(async () => { await result.current.payMutation.mutateAsync(); });
        expect(mocks.record.mock.calls[0][0].requestId).toBe(mocks.record.mock.calls[1][0].requestId);
    });

    it('does not close or claim success on an unsuccessful host response', async () => {
        mocks.record.mockResolvedValueOnce({ success: false });
        const { result } = setup();
        await waitFor(() => expect(result.current.invoice?.id).toBe('invoice-1'));
        await act(async () => { await expect(result.current.payMutation.mutateAsync()).rejects.toThrow(); });
        expect(mocks.close).not.toHaveBeenCalled();
        expect(mocks.updateAppointment).not.toHaveBeenCalled();
    });

    it('keeps the same receipt when the host response is malformed or absent', async () => {
        mocks.record.mockResolvedValueOnce(null);
        const { result } = setup();
        await waitFor(() => expect(result.current.invoice?.id).toBe('invoice-1'));
        await act(async () => { await expect(result.current.payMutation.mutateAsync()).rejects.toThrow(); });
        expect(result.current.hasPendingRequest).toBe(true);
        expect(mocks.close).not.toHaveBeenCalled();
        await act(async () => { await result.current.payMutation.mutateAsync(); });
        expect(mocks.record.mock.calls[0][0]).toEqual(mocks.record.mock.calls[1][0]);
    });

    it('retries the original receipt after reopening even when the balance has refreshed', async () => {
        mocks.record.mockRejectedValueOnce(new Error('response lost after commit'));
        const first = setup();
        await waitFor(() => expect(first.result.current.invoice?.id).toBe('invoice-1'));
        act(() => first.result.current.setAmountToPay(500));
        await act(async () => { await expect(first.result.current.payMutation.mutateAsync()).rejects.toThrow(); });
        const request = mocks.record.mock.calls[0][0];
        first.unmount();
        mocks.getInvoice.mockResolvedValue({ id: 'invoice-1', amount: 2000, total: 2000, paid: 500 });
        const reopened = setup();
        await waitFor(() => expect(reopened.result.current.invoice?.paid).toBe(500));
        expect(reopened.result.current.hasPendingRequest).toBe(true);
        expect(reopened.result.current.amountToPay).toBe(500);
        expect(reopened.result.current.remainingAfterPayment).toBe(1500);
        await act(async () => { await reopened.result.current.payMutation.mutateAsync(); });
        expect(mocks.record.mock.calls[1][0]).toEqual(request);
        act(() => reopened.rerender({ isOpen: false }));
        act(() => reopened.rerender({ isOpen: true }));
        await waitFor(() => expect(reopened.result.current.amountToPay).toBe(1500));
    });
});
