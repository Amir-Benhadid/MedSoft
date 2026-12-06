import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useContactLensSync } from '@/ui/hooks/useContactLensSync';
import { useConsultationStore } from '@/ui/store/consultationStore';

vi.mock('@/ui/services/LentilleService', () => ({ lentilleService: {
    convertToContactLens: vi.fn().mockResolvedValue({ sphere: -1, cylinder: 0, axis: 0 }),
} }));

describe('derived contact-lens document state', () => {
    beforeEach(() => useConsultationStore.getState().reset());
    it('does not dirty a freshly loaded consultation, but persists edited brand alternatives', async () => {
        useConsultationStore.getState().loadConsultation({ id: 'c1', patient_id: 'p1', right_eye: { lensBrand: 'Acuvue' } });
        renderHook(() => useContactLensSync());
        await waitFor(() => expect(useConsultationStore.getState().documentOverrides.contacts?.rightEye?.lensBrand).toBe('Acuvue'));
        expect(useConsultationStore.getState().isDirty).toBe(false);
        act(() => useConsultationStore.getState().updateRightEyeField('lensBrand', 'Acuvue ou Alcon'));
        await waitFor(() => expect(useConsultationStore.getState().documentOverrides.contacts?.rightEye?.lensBrand).toBe('Acuvue ou Alcon'));
        expect(useConsultationStore.getState().isDirty).toBe(true);
    });
});
