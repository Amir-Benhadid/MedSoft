import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ConsultationSection from '@/ui/components/secretary/workflow/ConsultationSection';
import { ConfigProvider } from '@/ui/contexts/ConfigContext';

vi.mock('@/ui/hooks/useWorkflow', () => ({ useInConsultation: () => ({ id: 'p1', appointmentId: 'a1', name: 'Test', surname: 'Patient' }) }));
vi.mock('@/ui/hooks/useAppointments', () => ({ useUpdateAppointment: () => ({ mutate: vi.fn() }) }));
vi.mock('@/ui/hooks/useWaitlist', () => ({ useUpdateWaitlistStatus: () => ({ mutate: vi.fn() }) }));
afterEach(cleanup);

describe('secretary clinical completion', () => {
    it('does not offer secretary completion on a LAN client', () => {
        render(<ConfigProvider config={{ appMode: 'secretary', serverMode: 'client' }}><ConsultationSection /></ConfigProvider>);
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
        expect(screen.getByText(/confirmation du médecin/i)).toBeInTheDocument();
    });
    it('preserves standalone secretary completion', () => {
        render(<ConfigProvider config={{ appMode: 'secretary', serverMode: 'host' }}><ConsultationSection /></ConfigProvider>);
        expect(screen.getByRole('button')).toBeInTheDocument();
    });
});
