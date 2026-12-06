import { describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePatientListLogic } from '@/ui/components/doctor/patient-list/usePatientListLogic';

vi.mock('@/ui/hooks/useWaitlist', () => ({ useWaitlist: () => ({ data: [], isLoading: false }) }));
vi.mock('@/ui/lib/orpc/client', () => ({ orpcClient: {
    appointments: { list: vi.fn().mockResolvedValue([
        { id: 'a1', patient_id: 'p1', patient: { name: 'Premier' }, state: 'present', start_time: '2026-11-29T08:00:00', arrived_at: '2026-11-29T10:20:00' },
        { id: 'a2', patient_id: 'p2', patient: { name: 'Second' }, state: 'present', start_time: '2026-11-29T09:00:00', arrived_at: '2026-11-29T10:00:00' },
    ]) }, stats: { getTodayStats: vi.fn().mockResolvedValue({}) },
} }));

describe('doctor presence times', () => {
    it('uses appointment check-in time and orders waiting patients by arrival', async () => {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const { result } = renderHook(() => usePatientListLogic(), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
        await waitFor(() => expect(result.current.unifiedList).toHaveLength(2));
        expect(result.current.unifiedList[0].patientId).toBe('p2');
        expect(result.current.unifiedList[0].arrivalTime).toEqual(new Date('2026-11-29T10:00:00'));
    });
});
