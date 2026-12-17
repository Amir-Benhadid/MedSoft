import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { Route } from '@/ui/routes/doctor';

const mocks = vi.hoisted(() => ({
    search: {
        patientId: 'patient-1',
        mode: 'radiography',
        action: 'consultation' as 'view' | 'consultation',
        entrySource: undefined as 'shared_record' | undefined,
    },
    logic: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
    createFileRoute: () => (options: { component: () => React.ReactNode }) => ({
        options,
        useSearch: () => mocks.search,
    }),
    useNavigate: () => vi.fn(),
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: null }) }));
vi.mock('@/ui/hooks/useRealtime', () => ({ useRealtime: vi.fn() }));
vi.mock('@/ui/components/doctor/DoctorPatientList', () => ({ default: () => null }));
vi.mock('@/ui/components/doctor/DoctorDashboard', () => ({ default: () => null }));
vi.mock('@/ui/components/doctor/messaging/FloatingMessaging', () => ({ FloatingMessaging: () => null }));
vi.mock('@/ui/components/doctor/documents/DocumentsContainer', () => ({ default: () => null }));
vi.mock('@/ui/components/doctor/FinishConsultationSheet', () => ({ FinishConsultationSheet: () => null }));
vi.mock('@/ui/components/doctor/history/HistorySheet', () => ({ HistorySheet: () => null }));
vi.mock('@/ui/components/doctor/dashboard/useDoctorDashboardLogic', () => ({
    useDoctorDashboardLogic: mocks.logic,
}));

describe('Exploration route', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.search.action = 'consultation';
        mocks.search.entrySource = undefined;
        mocks.logic.mockReturnValue({ isPatientLoading: true });
    });

    it('passes the consultation action through to the dashboard logic', () => {
        const Page = Route.options.component!;
        render(<Page />);
        expect(mocks.logic).toHaveBeenCalledWith(expect.objectContaining({
            patientId: 'patient-1', mode: 'radiography', action: 'consultation',
        }));
    });

    it('preserves view mode and the shared-record source', () => {
        mocks.search.action = 'view';
        mocks.search.entrySource = 'shared_record';
        const Page = Route.options.component!;
        render(<Page />);
        expect(mocks.logic).toHaveBeenCalledWith(expect.objectContaining({
            action: 'view', entrySource: 'shared_record',
        }));
    });
});
