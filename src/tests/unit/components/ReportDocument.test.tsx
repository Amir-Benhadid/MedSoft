import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ReportDocument, { generateReportPDF } from '@/ui/components/doctor/documents/ReportDocument';
import DocumentPreview from '@/ui/components/doctor/documents/DocumentPreview';
import { createPdfContext } from '@/ui/components/doctor/documents/PdfUtils';
import { useConsultationStore } from '@/ui/store/consultationStore';

type Report = NonNullable<Parameters<typeof generateReportPDF>[6]>;
type Source = { right?: Parameters<typeof generateReportPDF>[2]; left?: Parameters<typeof generateReportPDF>[3]; exam?: Parameters<typeof generateReportPDF>[4]; tono?: Parameters<typeof generateReportPDF>[5] };
const patient = { name: 'Patient', surname: 'Exemple', dob: '1980-01-01' };
const marker = 'SOURCE_VALUE';
const cases: Array<{ field: keyof Report; source: Source; legacy?: Report }> = [
    { field: 'generalMedicalHistory', source: { exam: { generalMedicalHistory: marker } } },
    { field: 'ophthalmologicalHistory', source: { exam: { ophthalmologicalHistory: marker } } },
    { field: 'fondOeil', source: { exam: { fundus: { fundus_exam: marker } } } },
    { field: 'conclusion', source: { exam: { diagnosis: marker } } },
    { field: 'tonometryOD', source: { tono: { right_eye: { corrected_iop: marker } } } },
    { field: 'tonometryOG', source: { tono: { left_eye: { corrected_iop: marker } } } },
];
for (const [suffix, eye, sourceKey] of [
    ['VL_SC_OD', 'right', 'visualAcuityVL_SC'], ['VL_SC_OG', 'left', 'visualAcuityVL_SC'],
    ['VL_AC_OD', 'right', 'visualAcuityVL_AC'], ['VL_AC_OG', 'left', 'visualAcuityVL_AC'],
    ['VP_SC_OD', 'right', 'visualAcuityVP_SC'], ['VP_SC_OG', 'left', 'visualAcuityVP_SC'],
    ['VP_AC_OD', 'right', 'visualAcuityVP_AC'], ['VP_AC_OG', 'left', 'visualAcuityVP_AC'],
] as const) {
    const field = `visualAcuity${suffix}` as keyof Report;
    const source = { [eye]: { [sourceKey]: marker } };
    cases.push({ field, source });
    cases.push({ field: `printVisualAcuity${suffix}` as keyof Report, source, legacy: { [field]: marker } });
}

async function pdfText(source: Source, report: Report) {
    const context = await createPdfContext();
    const drawText = vi.spyOn(context.page, 'drawText');
    await generateReportPDF(context, patient, source.right, source.left, source.exam, source.tono, report);
    return drawText.mock.calls.map(([text]) => text).join(' ');
}

describe('report PDF document-specific clearing', () => {
    it.each(cases)('does not restore the original $field after it is cleared', async ({ field, source, legacy }) => {
        expect(await pdfText(source, legacy ?? {})).toContain(marker);
        expect(await pdfText(source, { ...legacy, [field]: '' })).not.toContain(marker);
    });
    it('does not calculate tonometry again after the document value was cleared', async () => {
        const source = { tono: { right_eye: { iop: '20', pachymetry: '545' } } };
        expect(await pdfText(source, {})).toContain('20 mmHg');
        expect(await pdfText(source, { tonometryOD: '' })).not.toContain('mmHg');
    });
});

describe('report form and on-screen preview clearing', () => {
    beforeEach(() => {
        useConsultationStore.getState().reset();
        useConsultationStore.getState().loadConsultation({
            id: 'c1', patient_id: 'p1', patient,
            right_eye: { visualAcuityVL_SC: '9/10', visualAcuityVL_AC: '10/10', corrected_iop: '17' },
            left_eye: { visualAcuityVL_SC: '8/10', visualAcuityVL_AC: '6/10', corrected_iop: '19' },
            clinical_exam: { generalMedicalHistory: 'ORIGINAL_GENERAL', ophthalmologicalHistory: 'ORIGINAL_OPH', diagnosis: 'ORIGINAL_DIAGNOSIS', fundus: { fundus_exam: 'ORIGINAL_FUNDUS' } },
            documents_data: { report: { inspection: 'KEEP_SECTION', generalMedicalHistory: 'ORIGINAL_GENERAL', ophthalmologicalHistory: 'ORIGINAL_OPH', conclusion: 'ORIGINAL_DIAGNOSIS', fondOeil: 'ORIGINAL_FUNDUS' },
                unifiedDocumentsState: { printControlFlags: { includeVisualAcuityWithoutCorrection: true, includeVisualAcuityWithCorrection: true, includeTonometry: true } } },
        });
    });
    it.each([
        ['9/10', 'printVisualAcuityVL_SC_OD'], ['8/10', 'printVisualAcuityVL_SC_OG'],
        ['10/10', 'printVisualAcuityVL_AC_OD'], ['6/10', 'printVisualAcuityVL_AC_OG'],
        ['17', 'tonometryOD'], ['19', 'tonometryOG'],
    ] as const)('keeps the %s document input empty without changing its origin', (value, key) => {
        render(<ReportDocument />);
        fireEvent.change(screen.getByDisplayValue(value), { target: { value: '' } });
        expect(screen.queryByDisplayValue(value)).not.toBeInTheDocument();
        expect(useConsultationStore.getState().documentOverrides.report?.[key]).toBe('');
        expect(useConsultationStore.getState().rightEye.visualAcuityVL_SC).toBe('9/10');
        expect(useConsultationStore.getState().rightEye.corrected_iop).toBe('17');
    });
    it('hides cleared source-derived fields in the preview while preserving clinical originals', () => {
        render(<DocumentPreview activeDocTab="report" />);
        act(() => useConsultationStore.getState().setDocumentOverride('report', {
            inspection: 'KEEP_SECTION', generalMedicalHistory: '', ophthalmologicalHistory: '', conclusion: '', fondOeil: '',
            printVisualAcuityVL_SC_OD: '', printVisualAcuityVL_SC_OG: '', printVisualAcuityVL_AC_OD: '', printVisualAcuityVL_AC_OG: '', tonometryOD: '', tonometryOG: '',
        }));
        expect(screen.queryAllByText(/ORIGINAL_/)).toHaveLength(0);
        expect(screen.queryAllByText(/OD: 9\/10|OG: 8\/10|OD: 17 mmHg|OG: 19 mmHg/)).toHaveLength(0);
        expect(useConsultationStore.getState().clinicalExam.diagnosis).toBe('ORIGINAL_DIAGNOSIS');
    });
});
