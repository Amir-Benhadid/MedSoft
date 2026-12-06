import { describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { createPdfContext } from '@/ui/components/doctor/documents/PdfUtils';
import { generateGlassesPDF } from '@/ui/components/doctor/documents/GlassesDocument';
import { generateContactLensesPDF } from '@/ui/components/doctor/documents/ContactLensesDocument';

const patient = { name: 'Patient', surname: 'Exemple', dob: '1980-01-01' };

describe('multiple optical choices in generated PDFs', () => {
    it('draws the alternatives separated by ou in the glasses PDF', async () => {
        const context = await createPdfContext();
        const drawText = vi.spyOn(context.page, 'drawText');
        const eye = { sph: '-1.00', cyl: '', axis: '', add: '', glassType: 'Anti-UV ou Photochromiques', nearSph: '', nearCyl: '', nearAxis: '' };
        const bytes = await generateGlassesPDF(context, patient, { rightEye: eye, leftEye: eye }, { includeGlassType: true, includeFarVision: true, includeNearVision: false });
        expect(drawText.mock.calls.map(([text]) => text).join(' ')).toContain('Anti-UV ou Photochromiques');
        expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
    });

    it('draws multiple brands and materials with ou in the contact-lens PDF', async () => {
        const context = await createPdfContext();
        const drawText = vi.spyOn(context.page, 'drawText');
        const eye = { sph: '-1.00', cyl: '', axis: '', diam: '14.00', axis_k: '8.40', contactLensType: 'Sphérique',
            lensBrand: 'Acuvue ou Alcon', lensType: 'RGP ou Sclérale' };
        const bytes = await generateContactLensesPDF(context, patient, { rightEye: eye, leftEye: eye });
        const text = drawText.mock.calls.map(([line]) => line).join(' ');
        expect(text).toContain('Acuvue ou Alcon');
        expect(text).toContain('RGP ou Sclérale');
        expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
    });
});
