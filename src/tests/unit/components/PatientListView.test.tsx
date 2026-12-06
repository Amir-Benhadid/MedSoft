import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PatientListView from '@/ui/components/doctor/patient-list/PatientListView';

describe('doctor patient list arrival display', () => {
    it.each(['waiting', 'in_consultation'] as const)('shows presence time instead of appointment time for %s', status => {
        render(<PatientListView list={[{ patientId: 'p1', patient: { name: 'Jean', surname: 'Dupont' }, source: 'appointment', status,
            time: new Date('2026-11-29T08:00:00'), arrivalTime: new Date('2026-11-29T10:15:00') }]} selectedId={null} onSelect={vi.fn()} isLoading={false} />);
        expect(screen.getByText('10:15')).toBeInTheDocument();
        expect(screen.queryByText('08:00')).not.toBeInTheDocument();
    });
});
