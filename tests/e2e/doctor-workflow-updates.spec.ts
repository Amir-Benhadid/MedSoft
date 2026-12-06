import { test, expect, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const baseURL = process.env.E2E_UI_URL || 'http://127.0.0.1:3001';

/** Synthetic IPC boundary: these tests never access a real patient database. */
async function installFixture(page: Page, withReportSource = false) {
    await page.routeWebSocket(/socket\.io/, socket => socket.close());
    await page.addInitScript((withReportSource) => {
        const today = new Date().toLocaleDateString('en-CA');
        const patient = { id: 'workflow-p1', name: 'Patient', surname: 'Exemple', dob: '1980-01-01', phone: '0000000000', address: {}, gen_ants: '', oph_ants: '' };
        const consultation = { id: 'workflow-c1', patient_id: patient.id, date: `${today}T09:00:00`, type: 'Consultation', status: 'pending',
            left_eye: {}, right_eye: withReportSource ? { visualAcuityVL_SC: '9/10', visualAcuityVL_AC: '10/10', corrected_iop: '17' } : {},
            clinical_exam: withReportSource ? { generalMedicalHistory: 'ORIGINAL_GENERAL', ophthalmologicalHistory: 'ORIGINAL_OPH', inspection: 'KEEP_REPORT_SECTION',
                diagnosis: 'ORIGINAL_CONCLUSION', fundus: { fundus_exam: 'ORIGINAL_FUNDUS' } } : {},
            prescription: { treatments: [] }, documents_data: withReportSource ? {
                report: { generalMedicalHistory: 'ORIGINAL_GENERAL', ophthalmologicalHistory: 'ORIGINAL_OPH', inspection: 'KEEP_REPORT_SECTION', fondOeil: 'ORIGINAL_FUNDUS', conclusion: 'ORIGINAL_CONCLUSION',
                    printVisualAcuityVL_SC_OD: '9/10', printVisualAcuityVL_AC_OD: '10/10', tonometryOD: '17' },
                unifiedDocumentsState: { printControlFlags: { includeVisualAcuityWithoutCorrection: true, includeVisualAcuityWithCorrection: true, includeTonometry: true } },
            } : {} };
        const saves: Array<{ id: string; updates: Record<string, unknown> }> = [];
        Object.assign(window, { __workflowSaves: saves, electronAPI: {
            checkSetup: async () => ({ isSetup: true, config: { appMode: 'both', serverMode: 'host', businessName: 'Cabinet test' } }),
            getVersion: async () => '1.1.9-test', getName: async () => 'MedSoft Test', platform: 'linux',
            onDataChanged: () => () => {}, onUpdateAvailable: () => () => {}, onUpdateDownloaded: () => () => {},
            onDownloadProgress: () => () => {}, onUpdateError: () => () => {},
            invoke: async (_channel: string, { procedure, input }: { procedure: string; input: { id?: string; updates?: Record<string, unknown> } }) => {
                let data: unknown = null;
                if (procedure === 'patients.get') data = patient;
                else if (procedure === 'consultations.listByPatient') data = [structuredClone(consultation)];
                else if (procedure === 'consultations.get') data = structuredClone(consultation);
                else if (procedure === 'consultations.update') {
                    saves.push(structuredClone(input) as { id: string; updates: Record<string, unknown> });
                    Object.assign(consultation, structuredClone(input.updates));
                    data = { success: true };
                } else if (procedure === 'appointments.list') data = [{ id: 'workflow-a1', patient_id: patient.id, patient, state: 'present', start_time: `${today}T08:00:00`, arrived_at: `${today}T10:15:00` }];
                else if (procedure === 'consultationTypes.list') data = [{ id: 1, label: 'Consultation standard', amount: 2000, nature: 'normal', color: '#000000', is_active: 1 }];
                else if (procedure === 'stats.getTodayStats') data = { totalPresent: 1, totalAppointments: 1, patientsWaiting: 1, patientsInConsultation: 0 };
                else if (/list|getAll|search/i.test(procedure)) data = [];
                return { data, error: null };
            },
        } });
    }, withReportSource);
}

test('cleared report fields stay blank in the form, saved document and actual generated PDF', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1080 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await installFixture(page, true);
    await page.goto(`${baseURL}/doctor?window=main&patientId=workflow-p1&consultationId=workflow-c1&action=consultation`);
    await expect(page.getByRole('heading', { name: 'Historique', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Compte Rendu', exact: true }).click();
    for (const field of ['antécédents généraux', 'antécédents ophtalmologiques', 'fond d’œil', 'conclusion', 'acuité sans correction OD', 'acuité avec correction OD', 'tonométrie OD']) {
        const input = page.getByRole('textbox', { name: `Compte rendu : ${field}`, exact: true });
        await input.fill('');
        await expect(input).toHaveValue('');
    }
    const preview = page.getByText('COMPTE RENDU OPHTALMOLOGIQUE', { exact: true }).locator('..');
    await expect(preview).not.toContainText('ORIGINAL_');
    await expect(preview).not.toContainText('9/10');
    await expect(preview).not.toContainText('mmHg');
    await expect(page.getByRole('status').filter({ hasText: /^Enregistré$/ })).toBeVisible();
    const saved = await page.evaluate(() => (window as unknown as { __workflowSaves: Array<{ updates: { clinical_exam: { diagnosis: string }; right_eye: { visualAcuityVL_SC: string }; documents_data: { report: { conclusion: string } } } }> }).__workflowSaves.at(-1));
    expect(saved?.updates.clinical_exam.diagnosis).toBe('ORIGINAL_CONCLUSION');
    expect(saved?.updates.right_eye.visualAcuityVL_SC).toBe('9/10');
    expect(saved?.updates.documents_data.report.conclusion).toBe('');
    await page.screenshot({ path: testInfo.outputPath('cleared-report.png'), fullPage: true });
    await page.getByRole('button', { name: 'Aperçu PDF', exact: true }).click();
    const iframe = page.getByTitle('PDF Preview', { exact: true });
    await expect(iframe).toHaveAttribute('src', /^blob:/);
    const url = await iframe.getAttribute('src');
    const bytes = await page.evaluate(async url => Array.from(new Uint8Array(await (await fetch(url!)).arrayBuffer())), url);
    const pdfPath = testInfo.outputPath('cleared-report.pdf');
    await writeFile(pdfPath, Buffer.from(bytes));
    // Poppler extracts text from the real PDF produced through the preview button.
    const text = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' });
    expect(text).toContain('KEEP_REPORT_SECTION');
    expect(text).not.toMatch(/ORIGINAL_|9\/10|10\/10|mmHg/);
    expect(errors).toEqual([]);
});

test('doctor list displays check-in time, not appointment time', async ({ page }) => {
    await installFixture(page);
    await page.goto(`${baseURL}/doctor?window=main`);
    await expect(page.getByText('10:15', { exact: true })).toBeVisible();
    await expect(page.getByText('08:00', { exact: true })).toHaveCount(0);
});

for (const width of [1280, 1920]) {
    test(`multiple optical choices autosave and appear in the document preview at ${width}px`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: 1080 });
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
        await installFixture(page);
        await page.goto(`${baseURL}/doctor?window=main&patientId=workflow-p1&consultationId=workflow-c1&action=consultation`);
        await expect(page.getByRole('heading', { name: 'Historique', exact: true })).toBeVisible();
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Verres OD', exact: true }).click();
        await page.getByRole('checkbox', { name: 'Anti-UV', exact: true }).check();
        await page.getByRole('checkbox', { name: 'Photochromiques', exact: true }).check();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('button', { name: 'Verres OD', exact: true })).toBeFocused();
        await expect.poll(() => page.evaluate(() => {
            const saves = (window as unknown as { __workflowSaves: Array<{ updates: { right_eye?: { glassType?: string }; status?: string; payment?: unknown } }> }).__workflowSaves;
            return saves.some(save => save.updates.right_eye?.glassType === 'Anti-UV ou Photochromiques' && !('status' in save.updates) && !('payment' in save.updates));
        })).toBe(true);
        await expect(page.getByRole('status').filter({ hasText: /^Enregistré$/ })).toBeVisible();
        await page.getByRole('button', { name: 'Lunettes', exact: true }).click();
        await page.getByRole('checkbox', { name: 'Type de verres', exact: true }).check();
        await expect(page.getByText('Type de verre: Anti-UV ou Photochromiques', { exact: true })).toBeVisible();
        await expect(page.getByRole('status').filter({ hasText: /^Enregistré$/ })).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath(`doctor-glasses-${width}.png`), fullPage: true });

        await page.getByRole('button', { name: 'Marque OD', exact: true }).click();
        await page.getByRole('checkbox', { name: 'Acuvue', exact: true }).check();
        await page.getByRole('checkbox', { name: 'Alcon', exact: true }).check();
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Lentilles', exact: true }).click();
        await expect(page.getByText('OD: Acuvue ou Alcon', { exact: true })).toBeVisible();
        await expect(page.getByRole('status').filter({ hasText: /^Enregistré$/ })).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath(`doctor-contacts-${width}.png`), fullPage: true });
        expect(errors).toEqual([]);
    });
}
