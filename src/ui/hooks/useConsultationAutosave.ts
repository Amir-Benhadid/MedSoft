import { useEffect, useRef, useState } from 'react';
import { useConsultationStore } from '@/ui/store/consultationStore';

export type AutosaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

/** Only editable clinical content: no lifecycle, scheduling or payment fields. */
export function getConsultationDraft(state = useConsultationStore.getState()) {
    return {
        left_eye: state.leftEye, right_eye: state.rightEye,
        clinical_exam: { ...state.clinicalExam, dilatationRequired: state.dilatationRequired },
        prescription: { treatments: state.prescriptions }, documents_data: state.documentOverrides,
        patient_id: state.patientId!,
    };
}

export function useConsultationAutosave({ consultationId, patientId, enabled, isSaving, save }: {
    consultationId: string | null; patientId: string; enabled: boolean; isSaving: boolean; save: () => Promise<unknown>;
}) {
    const state = useConsultationStore();
    const [status, setStatus] = useState<AutosaveStatus>('idle');
    const firstEditAt = useRef<number | null>(null);
    const failedFingerprint = useRef<string | null>(null);
    const lifecycle = useRef({ generation: 0 });
    const saveRef = useRef(save);
    saveRef.current = save;

    useEffect(() => {
        const session = lifecycle.current;
        firstEditAt.current = null;
        failedFingerprint.current = null;
        setStatus('idle');
        return () => { session.generation++; };
    }, [consultationId, patientId]);

    useEffect(() => {
        if (!enabled || !consultationId || state.consultationId !== consultationId || state.patientId !== patientId) return;
        if (!state.isDirty) {
            firstEditAt.current = null;
            failedFingerprint.current = null;
            if (!isSaving) setStatus(previous => previous === 'idle' ? 'idle' : 'saved');
            return;
        }
        if (isSaving) return;
        const fingerprint = JSON.stringify(getConsultationDraft());
        if (failedFingerprint.current === fingerprint) return; // No retry storm: a new edit or manual save retries.
        firstEditAt.current ??= Date.now();
        setStatus('pending');
        const currentGeneration = lifecycle.current.generation;
        const timer = setTimeout(async () => {
            const current = useConsultationStore.getState();
            if (!current.isDirty || current.consultationId !== consultationId || current.patientId !== patientId) return;
            const attemptedFingerprint = JSON.stringify(getConsultationDraft());
            firstEditAt.current = null;
            setStatus('saving');
            try {
                await saveRef.current();
                if (lifecycle.current.generation === currentGeneration) {
                    failedFingerprint.current = null;
                    setStatus(useConsultationStore.getState().isDirty ? 'pending' : 'saved');
                }
            } catch {
                if (lifecycle.current.generation === currentGeneration) {
                    failedFingerprint.current = attemptedFingerprint;
                    setStatus('error');
                }
            }
        }, Math.max(0, Math.min(1000, 5000 - (Date.now() - firstEditAt.current))));
        return () => clearTimeout(timer);
    }, [enabled, consultationId, patientId, isSaving, state.consultationId, state.patientId, state.isDirty,
        state.leftEye, state.rightEye, state.clinicalExam, state.dilatationRequired, state.prescriptions, state.documentOverrides]);

    useEffect(() => {
        const guard = (event: BeforeUnloadEvent) => {
            const current = useConsultationStore.getState();
            if (current.consultationId === consultationId && current.isDirty) { event.preventDefault(); event.returnValue = ''; }
        };
        window.addEventListener('beforeunload', guard);
        return () => window.removeEventListener('beforeunload', guard);
    }, [consultationId]);

    return status;
}
