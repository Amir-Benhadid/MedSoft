import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardMultiSelect } from '@/ui/components/ui/dashboard-multi-select';
import { EyeRefractionPanel } from '@/ui/components/doctor/dashboard/EyeRefractionPanel';
import { useConsultationStore } from '@/ui/store/consultationStore';

function Example({ disabled = false, initialValue = '' }) {
    const [value, setValue] = useState(initialValue);
    return <><DashboardMultiSelect value={value} onChange={setValue} placeholder="Verres OD" disabled={disabled}
        options={[{ value: 'Anti-UV', label: 'Anti-UV' }, { value: 'Photochromiques', label: 'Photochromiques' }]} /><output>{value}</output></>;
}
describe('optical multiple selection', () => {
    beforeEach(() => {
        class Observer { observe() {} unobserve() {} disconnect() {} }
        vi.stubGlobal('ResizeObserver', Observer);
        vi.stubGlobal('IntersectionObserver', Observer);
        useConsultationStore.getState().reset();
    });
    afterEach(() => vi.unstubAllGlobals());
    it('keeps multiple treatments selected, joins them with ou, and allows deselection', async () => {
        const user = userEvent.setup();
        render(<Example />);
        await user.click(screen.getByRole('button', { name: 'Verres OD' }));
        await user.click(screen.getByRole('checkbox', { name: 'Anti-UV' }));
        await user.click(screen.getByRole('checkbox', { name: 'Photochromiques' }));
        expect(screen.getByRole('status')).toHaveTextContent('Anti-UV ou Photochromiques');
        await user.click(screen.getByRole('checkbox', { name: 'Anti-UV' }));
        expect(screen.getByRole('status')).toHaveTextContent('Photochromiques');
    });
    it('preserves an existing custom value and adds a typed alternative using Enter', async () => {
        const user = userEvent.setup();
        render(<Example initialValue="Ancien verre" />);
        await user.click(screen.getByRole('button', { name: 'Verres OD' }));
        expect(screen.getByRole('checkbox', { name: 'Ancien verre' })).toBeChecked();
        const search = screen.getByRole('textbox', { name: 'Rechercher ou ajouter : Verres OD' });
        fireEvent.change(search, { target: { value: 'Verre personnalisé' } });
        fireEvent.keyDown(search, { key: 'Enter' });
        expect(screen.getByRole('status')).toHaveTextContent('Ancien verre ou Verre personnalisé');
    });
    it('does not allow editing a disabled field', () => {
        render(<Example disabled />);
        expect(screen.getByRole('button', { name: 'Verres OD' })).toBeDisabled();
    });
    it('supports keyboard dismissal and restores focus to its trigger', async () => {
        const user = userEvent.setup();
        render(<Example />);
        const trigger = screen.getByRole('button', { name: 'Verres OD' });
        await user.click(trigger);
        await user.keyboard('{Escape}');
        expect(trigger).toHaveFocus();
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });
    it('keeps chosen brands and treatments in the clinical store and glass document with ou', async () => {
        const user = userEvent.setup();
        render(<EyeRefractionPanel side="right" />);
        await user.click(screen.getByRole('button', { name: 'Marque OD' }));
        await user.click(screen.getByRole('checkbox', { name: 'Acuvue' }));
        await user.click(screen.getByRole('checkbox', { name: /^Alcon$/ }));
        expect(useConsultationStore.getState().rightEye.lensBrand).toBe('Acuvue ou Alcon');
        await user.keyboard('{Escape}');
        await user.click(screen.getByRole('button', { name: 'Verres OD' }));
        await user.click(screen.getByRole('checkbox', { name: 'Anti-UV' }));
        await user.click(screen.getByRole('checkbox', { name: 'Photochromiques' }));
        const state = useConsultationStore.getState();
        expect(state.leftEye.glassType).toBe('Anti-UV ou Photochromiques');
        expect(state.rightEye.glassType).toBe('Anti-UV ou Photochromiques');
        expect(state.documentOverrides.unifiedDocumentsState?.printStates?.printGlassesData?.rightEye.glassType).toBe('Anti-UV ou Photochromiques');
    });
});
