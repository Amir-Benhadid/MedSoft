import { describe, expect, it } from 'vitest';
import { calculateCorrectedIop, calculateMeasuredIop } from '@/ui/components/secretary/patient/ClinicalDataSheet';

describe('ClinicalDataSheet IOP calculations', () => {
    it('calculates corrected IOP using PIO and pachymetry', () => {
        expect(calculateCorrectedIop('16', '450')).toBe('21');
    });

    it('reverse-calculates PIO when corrected IOP is edited', () => {
        expect(calculateMeasuredIop('18', '545')).toBe('18');
    });

    it('returns an empty value when the calculation inputs are incomplete', () => {
        expect(calculateCorrectedIop('', '545')).toBe('');
        expect(calculateMeasuredIop('18', '')).toBe('');
    });
});
