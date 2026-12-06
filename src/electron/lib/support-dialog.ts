import type { MessageBoxOptions } from 'electron';
import type { DiagnosticSupport } from './support-upload.js';

type SupportActions = Pick<DiagnosticSupport, 'configuration' | 'pendingCount' | 'enqueueConsentedReport' | 'flush' | 'clearPending'>;

/** A native dialog works in both loader and clinical windows without exposing credentials to React. */
export function createSupportDialog(support: SupportActions, showBox: (options: MessageBoxOptions) => Promise<{ response: number }>) {
    let open = false;
    const confirmClear = async () => {
        const confirmation = await showBox({ type: 'warning', title: 'Support MedSoft', message: 'Annuler tous les envois en attente ?',
            detail: 'Seules les copies préparées pour le support seront supprimées. Les journaux locaux sont conservés. Un rapport déjà reçu par le support ne peut pas être retiré ici.',
            buttons: ['Conserver', 'Supprimer'], defaultId: 0, cancelId: 0 });
        if (confirmation.response === 1) await support.clearPending();
    };
    return async () => {
        if (open) return;
        open = true;
        try {
            let config;
            try { config = support.configuration(); } catch { config = null; }
            if (!config) {
                const choice = await showBox({ type: 'info', title: 'Support MedSoft', message: 'Envoi des diagnostics non configuré',
                    detail: 'Demandez au responsable technique de configurer support-config.json dans le dossier utilisateur MedSoft. Les journaux restent enregistrés localement.',
                    buttons: ['Fermer', 'Supprimer les rapports en attente'], defaultId: 0, cancelId: 0 });
                if (choice.response === 1) await confirmClear();
                return;
            }
            const pending = await support.pendingCount();
            const choice = await showBox({
                type: 'question', title: 'Support MedSoft', message: 'Envoyer un rapport de diagnostic ?',
                detail: `Destination : ${new URL(config.endpoint).origin}\n\nLe rapport contient au maximum les 1 000 derniers événements techniques (1 Mio), sans dossiers patients, notes cliniques ni mots de passe. Il ne contient pas votre base de données.\n\nEn cas de panne réseau, ce rapport sera réessayé automatiquement pendant 7 jours, uniquement vers cette destination. Aucun nouveau rapport ne sera créé sans votre accord.\n\nRapports en attente : ${pending}. Vous pouvez les supprimer pour annuler leur envoi.`,
                buttons: ['Envoyer un rapport', 'Réessayer les rapports en attente', 'Supprimer les rapports en attente', 'Annuler'],
                defaultId: 3, cancelId: 3, noLink: true,
            });
            if (choice.response === 3) return;
            if (choice.response === 2) {
                await confirmClear();
                return;
            }
            if (choice.response === 0) await support.enqueueConsentedReport();
            const result = await support.flush(true);
            await showBox({ type: result.blocked ? 'warning' : 'info', title: 'Support MedSoft',
                message: result.sent ? `${result.sent} rapport(s) reçu(s) par le support` : result.pending ? 'Rapport(s) conservé(s) sur cet ordinateur' : 'Aucun rapport en attente',
                detail: result.blocked
                    ? `${result.pending} en attente. Certains rapports nécessitent une vérification de la configuration ou de la destination avant un nouvel essai. Contactez le responsable technique.`
                    : result.pending ? `${result.pending} en attente. Nouvel essai automatique lors du retour du réseau, pendant 7 jours maximum.` : 'Les copies envoyées ont été retirées de la file locale. Les journaux originaux sont conservés.',
            });
        } catch {
            await showBox({ type: 'warning', title: 'Support MedSoft', message: 'Envoi des diagnostics indisponible',
                detail: 'Vérifiez la configuration du support, les droits du dossier et la limite de 5 rapports en attente. Les journaux restent enregistrés localement.' });
        } finally { open = false; }
    };
}
