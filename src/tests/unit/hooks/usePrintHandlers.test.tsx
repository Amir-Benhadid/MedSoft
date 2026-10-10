import { describe, it, expect, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, act } from '@testing-library/react';
import { usePrintHandlers } from '@/ui/components/doctor/documents/hooks/usePrintHandlers';
import { useConsultationStore } from '@/ui/store/consultationStore';

const mocks = vi.hoisted(() => ({
    generatePreviewUrl: vi.fn(),
    printDocument: vi.fn(),
}));

vi.mock('@/ui/components/doctor/documents/PrintingLogic', () => ({
    DocumentPrinter: {
        generatePreviewUrl: mocks.generatePreviewUrl,
        printDocument: mocks.printDocument,
    },
}));

function createWrapper() {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
    });

    return function Wrapper({ children }: { children: React.ReactNode }) {
        return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    };
}

describe('usePrintHandlers document synchronization', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useConsultationStore.getState().reset();
        useConsultationStore.getState().setPatient({
            id: 'patient-1',
            name: 'Jean',
            surname: 'Dupont',
            dob: '1980-01-01',
        });
        mocks.generatePreviewUrl.mockResolvedValue('blob:preview');
    });

    it('synchronizes document overrides before generating a preview immediately after an edit', async () => {
        const { result } = renderHook(
            () => usePrintHandlers({ activeDocTab: 'report' }),
            { wrapper: createWrapper() },
        );

        act(() => useConsultationStore.getState().updateClinicalExamField('inspection', 'Anomalie détectée'));

        await act(async () => {
            await result.current.handlePreview();
        });

        expect(mocks.generatePreviewUrl).toHaveBeenCalledWith(
            'report',
            expect.objectContaining({ id: 'patient-1' }),
            expect.objectContaining({
                reportData: expect.objectContaining({ inspection: 'Anomalie détectée' }),
            }),
        );
    });

    it('synchronizes document overrides before printing immediately after an edit', async () => {
        const { result } = renderHook(
            () => usePrintHandlers({ activeDocTab: 'report' }),
            { wrapper: createWrapper() },
        );

        mocks.printDocument.mockResolvedValue(undefined);
        act(() => useConsultationStore.getState().updateClinicalExamField('inspection', 'Anomalie détectée'));

        await act(async () => {
            await result.current.handlePrint();
        });

        expect(mocks.printDocument).toHaveBeenCalledWith(
            'report',
            expect.objectContaining({ id: 'patient-1' }),
            expect.objectContaining({
                reportData: expect.objectContaining({ inspection: 'Anomalie détectée' }),
            }),
        );
    });
});
