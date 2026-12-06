import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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
    afterEach(() => { vi.useRealTimers(); });
    beforeEach(() => {
        vi.clearAllMocks();
        useConsultationStore.getState().reset();
        mocks.getPatient.mockResolvedValue({ id: 'patient-1', name: 'Jean', surname: 'Dupont' });
        mocks.listByPatient.mockResolvedValue([oldConsultation, newConsultation]);
        mocks.update.mockResolvedValue({ success: true });
    });

    it('retains dirty changes and stays on the patient when the host reports an unsuccessful save', async () => {
        mocks.update.mockResolvedValueOnce({ success: false });
        const onBack = vi.fn();
        const { result } = renderHook(
            () => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id, onBack }),
            { wrapper: createWrapper() },
        );
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));
        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.25'));
        await act(async () => {
            await expect(result.current.saveMutation.mutateAsync({ finish: false, leave: true })).rejects.toThrow();
        });
        expect(useConsultationStore.getState().isDirty).toBe(true);
        expect(onBack).not.toHaveBeenCalled();
    });

    it('asks for confirmation before switching with dirty changes', async () => {
        const { result } = renderHook(
            () => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id }),
            { wrapper: createWrapper() },
        );

        await waitFor(() => expect(result.current.currentConsultationId).toBe(oldConsultation.id));
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));

        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.25'));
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
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));

        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.25'));
        act(() => result.current.handleSwitchConsultation(newConsultation));

        await act(async () => {
            await result.current.handleSaveAndSwitch();
        });

        expect(mocks.navigate).not.toHaveBeenCalled();
        expect(result.current.isSwitchingConsultation).toBe(false);
        expect(useConsultationStore.getState().isDirty).toBe(true);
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

    it('autosaves after a pause without completing the consultation, billing, navigating, or toasting', async () => {
        const onBack = vi.fn();
        renderHook(() => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id, onBack }), { wrapper: createWrapper() });
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));
        vi.useFakeTimers();
        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.25'));
        await act(async () => { await vi.advanceTimersByTimeAsync(900); });
        expect(mocks.update).not.toHaveBeenCalled();
        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.50'));
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(mocks.update).toHaveBeenCalledTimes(1);
        const request = mocks.update.mock.calls[0][0];
        expect(request.id).toBe(oldConsultation.id);
        expect(request.updates.left_eye.sph).toBe('-1.50');
        expect(request.updates).not.toHaveProperty('status');
        expect(request.updates).not.toHaveProperty('payment');
        expect(useConsultationStore.getState().isDirty).toBe(false);
        expect(mocks.toast).not.toHaveBeenCalled();
        expect(onBack).not.toHaveBeenCalled();
    });

    it('keeps changes typed during a save dirty until the next save succeeds', async () => {
        let resolve!: (value: { success: boolean }) => void;
        mocks.update.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
        renderHook(() => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id }), { wrapper: createWrapper() });
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));
        vi.useFakeTimers();
        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.25'));
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-2.00'));
        await act(async () => { resolve({ success: true }); });
        expect(useConsultationStore.getState().isDirty).toBe(true);
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(mocks.update).toHaveBeenCalledTimes(2);
        expect(mocks.update.mock.calls[1][0].updates.left_eye.sph).toBe('-2.00');
        expect(useConsultationStore.getState().isDirty).toBe(false);
    });

    it('keeps a failed autosave dirty without retrying in a loop, and retries after a new edit', async () => {
        mocks.update.mockResolvedValueOnce({ success: false });
        const { result } = renderHook(() => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id }), { wrapper: createWrapper() });
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));
        vi.useFakeTimers();
        act(() => useConsultationStore.getState().updateClinicalExamField('inspection', 'Observation initiale'));
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(result.current.autosaveStatus).toBe('error');
        expect(useConsultationStore.getState().isDirty).toBe(true);
        await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
        expect(mocks.update).toHaveBeenCalledTimes(1);
        act(() => useConsultationStore.getState().updateClinicalExamField('inspection', 'Observation corrigée'));
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(mocks.update).toHaveBeenCalledTimes(2);
        expect(useConsultationStore.getState().isDirty).toBe(false);
    });

    it('saves within five seconds even while typing continuously', async () => {
        renderHook(() => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id }), { wrapper: createWrapper() });
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));
        vi.useFakeTimers();
        for (let i = 0; i < 6; i++) {
            act(() => useConsultationStore.getState().updateClinicalExamField('inspection', `Observation ${i}`));
            await act(async () => { await vi.advanceTimersByTimeAsync(800); });
        }
        expect(mocks.update).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(200); });
        expect(mocks.update).toHaveBeenCalledTimes(1);
        expect(mocks.update.mock.calls[0][0].updates.clinical_exam.inspection).toBe('Observation 5');
    });

    it('does not autosave an untouched consultation or an abandoned consultation', async () => {
        mocks.listByPatient.mockResolvedValue([{ ...oldConsultation, status: 'abandoned' }]);
        renderHook(() => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id }), { wrapper: createWrapper() });
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));
        vi.useFakeTimers();
        await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
        expect(mocks.update).not.toHaveBeenCalled();
        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.25'));
        await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
        expect(mocks.update).not.toHaveBeenCalled();
    });

    it('serializes finishing behind an in-flight autosave so a draft cannot overwrite completion', async () => {
        let resolve!: (value: { success: boolean }) => void;
        mocks.update.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
        const onBack = vi.fn();
        const { result } = renderHook(() => useDoctorDashboardLogic({ patientId: 'patient-1', consultationId: oldConsultation.id, onBack }), { wrapper: createWrapper() });
        await waitFor(() => expect(useConsultationStore.getState().consultationId).toBe(oldConsultation.id));
        vi.useFakeTimers();
        act(() => useConsultationStore.getState().updateLeftEyeField('sph', '-1.25'));
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        expect(mocks.update).toHaveBeenCalledTimes(1);
        let finishing!: Promise<unknown>;
        act(() => { finishing = result.current.saveMutation.mutateAsync({ finish: true }); });
        expect(mocks.update).toHaveBeenCalledTimes(1);
        await act(async () => { resolve({ success: true }); await finishing; });
        expect(mocks.update).toHaveBeenCalledTimes(2);
        expect(mocks.update.mock.calls[0][0].updates).not.toHaveProperty('status');
        expect(mocks.update.mock.calls[1][0].updates.status).toBe('completed');
        expect(onBack).toHaveBeenCalledOnce();
    });
});
