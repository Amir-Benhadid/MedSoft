import { describe, it, expect, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useDoctorDashboardLogic } from '@/ui/components/doctor/dashboard/useDoctorDashboardLogic';
import { useConsultationStore } from '@/ui/store/consultationStore';

const mocks = vi.hoisted(() => ({
    listByPatient: vi.fn(),
    update: vi.fn(),
    getPatient: vi.fn(),
    navigate: vi.fn(),
    toast: vi.fn(),
}));

vi.mock('@/ui/lib/orpc/client', () => ({
    orpcClient: {
        patients: { get: mocks.getPatient },
        consultations: {
            listByPatient: mocks.listByPatient,
            update: mocks.update,
        },
    },
}));

vi.mock('@/ui/hooks/useConsultationTypes', () => ({
    useConsultationTypes: () => ({ data: [] }),
}));

vi.mock('@/ui/hooks/use-toast', () => ({
    useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => mocks.navigate,
}));

const oldConsultation = {
    id: 'consultation-old',
    patient_id: 'patient-1',
    date: '2026-10-09T09:00:00.000Z',
    type: 'Consultation',
    status: 'pending',
    left_eye: {},
    right_eye: {},
    clinical_exam: {},
    prescription: { treatments: [] },
};

const newConsultation = {
    ...oldConsultation,
    id: 'consultation-new',
    date: '2026-10-08T09:00:00.000Z',
};

function createWrapper() {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
    });

    return function Wrapper({ children }: { children: React.ReactNode }) {
        return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    };
}

describe('useDoctorDashboardLogic consultation switching', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useConsultationStore.getState().reset();
        mocks.getPatient.mockResolvedValue({ id: 'patient-1', name: 'Jean', surname: 'Dupont' });
        mocks.listByPatient.mockResolvedValue([oldConsultation, newConsultation]);
        mocks.update.mockResolvedValue(oldConsultation);
    });

    it('asks for confirmation before switching with dirty changes', async () => {
        const { result } = renderHook(
            () => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id }),
            { wrapper: createWrapper() },
        );

        await waitFor(() => expect(result.current.currentConsultationId).toBe(oldConsultation.id));

        act(() => {
            useConsultationStore.getState().updateLeftEyeField('sph', '-1.25');
        });

        act(() => result.current.handleSwitchConsultation(newConsultation));

        expect(result.current.pendingConsultationSwitch).toEqual(newConsultation);
        expect(mocks.update).not.toHaveBeenCalled();
        expect(mocks.navigate).not.toHaveBeenCalled();
    });

    it('saves and switches when the doctor confirms', async () => {
        const { result } = renderHook(
            () => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id }),
            { wrapper: createWrapper() },
        );

        await waitFor(() => expect(result.current.currentConsultationId).toBe(oldConsultation.id));
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));

        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.25'));
        act(() => result.current.handleSwitchConsultation(newConsultation));

        await act(async () => {
            await result.current.handleSaveAndSwitch();
        });

        expect(mocks.update).toHaveBeenCalledWith({
            id: oldConsultation.id,
            updates: expect.objectContaining({
                left_eye: expect.objectContaining({ sph: '-1.25' }),
                status: 'pending',
            }),
        });
        expect(mocks.navigate).toHaveBeenCalledWith({ search: expect.any(Function) });
        expect(mocks.update.mock.invocationCallOrder[0]).toBeLessThan(mocks.navigate.mock.invocationCallOrder[0]);
        expect(result.current.isSwitchingConsultation).toBe(false);
        expect(result.current.pendingConsultationSwitch).toBeNull();
    });

    it('discards changes and switches without saving when confirmed', async () => {
        const { result } = renderHook(
            () => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id }),
            { wrapper: createWrapper() },
        );

        await waitFor(() => expect(result.current.currentConsultationId).toBe(oldConsultation.id));
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));

        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.25'));
        act(() => result.current.handleSwitchConsultation(newConsultation));
        act(() => result.current.handleDiscardAndSwitch());

        expect(mocks.update).not.toHaveBeenCalled();
        expect(mocks.navigate).toHaveBeenCalledWith({ search: expect.any(Function) });
        expect(useConsultationStore.getState().isDirty).toBe(false);
        expect(result.current.pendingConsultationSwitch).toBeNull();
    });

    it('cancels a switch without saving or navigating', async () => {
        const { result } = renderHook(
            () => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id }),
            { wrapper: createWrapper() },
        );

        await waitFor(() => expect(result.current.currentConsultationId).toBe(oldConsultation.id));
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));

        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.25'));
        act(() => result.current.handleSwitchConsultation(newConsultation));
        act(() => result.current.handleCancelSwitch());

        expect(mocks.update).not.toHaveBeenCalled();
        expect(mocks.navigate).not.toHaveBeenCalled();
        expect(useConsultationStore.getState().isDirty).toBe(true);
        expect(result.current.pendingConsultationSwitch).toBeNull();
    });

    it('keeps the confirmation open when saving before the switch fails', async () => {
        mocks.update.mockRejectedValueOnce(new Error('save failed'));

        const { result } = renderHook(
            () => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id }),
            { wrapper: createWrapper() },
        );

        await waitFor(() => expect(result.current.currentConsultationId).toBe(oldConsultation.id));

        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.25'));
        act(() => result.current.handleSwitchConsultation(newConsultation));

        await act(async () => {
            await result.current.handleSaveAndSwitch();
        });

        expect(mocks.navigate).not.toHaveBeenCalled();
        expect(result.current.isSwitchingConsultation).toBe(false);
        expect(result.current.pendingConsultationSwitch).toEqual(newConsultation);
    });

    it('synchronizes document overrides before saving immediately after an edit', async () => {
        const { result } = renderHook(
            () => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id }),
            { wrapper: createWrapper() },
        );

        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));

        act(() => useConsultationStore.getState().updateClinicalExamField('inspection', 'Anomalie détectée'));

        await act(async () => {
            await result.current.saveMutation.mutateAsync({ finish: false });
        });

        expect(mocks.update).toHaveBeenCalledWith({
            id: oldConsultation.id,
            updates: expect.objectContaining({
                documents_data: expect.objectContaining({
                    report: expect.objectContaining({ inspection: 'Anomalie détectée' }),
                }),
            }),
        });
    });
});
