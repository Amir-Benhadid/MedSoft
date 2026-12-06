import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { orpcClient } from '@/ui/lib/orpc/client';
import { useToast } from '@/ui/hooks/use-toast';
import { useConsultationTypes } from '@/ui/hooks/useConsultationTypes';
import { getLocalISOString, getLocalTodayDate } from '@/ui/lib/time';
import { useConfig } from '@/ui/contexts/ConfigContext';
import { RecordVisitPaymentSchema, type RecordVisitPaymentInput } from '@/electron/db/schemas/visit-billing.schema';

interface UseSecretaryPaymentLogicProps {
    patientId: string;
    isOpen: boolean;
    onClose: () => void;
    appointmentId?: string;
    waitlistId?: string;
    onPaymentComplete?: () => void;
}

function readPendingRequest(key: string): RecordVisitPaymentInput | undefined {
    try {
        const value = sessionStorage.getItem(key);
        if (!value) return undefined;
        const parsed = RecordVisitPaymentSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : undefined;
    } catch {
        return undefined;
    }
}

export function useSecretaryPaymentLogic({ patientId, isOpen, onClose, appointmentId, waitlistId, onPaymentComplete }: UseSecretaryPaymentLogicProps) {
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const { appMode, serverMode } = useConfig();
    const isStandaloneSecretary = appMode === 'secretary' && serverMode !== 'client';
    const requestKey = `visit-payment:${patientId}:${appointmentId || ''}:${waitlistId || ''}`;
    const [hasPendingRequest, setHasPendingRequest] = useState(false);
    const [amountToPay, setAmountToPay] = useState<number | ''>('');
    const [notes, setNotes] = useState('');
    const [selectedTypeId, setSelectedTypeId] = useState('');
    const { data: consultationTypes = [] } = useConsultationTypes();
    const defaultType = consultationTypes.find(t => ['consultation standard', 'consulatation standard'].includes(t.label.toLowerCase())) || consultationTypes[0];

    useEffect(() => {
        setHasPendingRequest(!!readPendingRequest(requestKey));
    }, [requestKey, isOpen]);

    const { data: consultations, isLoading: isLoadingConsultations, isError: consultationsError } = useQuery({
        queryKey: ['consultations', 'list', patientId],
        queryFn: () => orpcClient.consultations.listByPatient({ patientId }),
        enabled: isOpen && !!patientId,
    });

    const today = getLocalTodayDate();
    const completedToday = consultations?.filter(c => c.date.startsWith(today) && c.status === 'completed' && !c.exclude_from_stats) || [];
    const linked = completedToday.filter(c => appointmentId ? c.appointment_id === appointmentId : !!waitlistId && c.waitlist_id === waitlistId);
    const legacy = completedToday.filter(c => !c.appointment_id && !c.waitlist_id);
    const latestConsultation = linked.length === 1 ? linked[0] : linked.length === 0 && legacy.length === 1 ? legacy[0] : undefined;

    const { data: invoice, isLoading: isLoadingInvoice, isError: invoiceError } = useQuery({
        queryKey: ['invoice', latestConsultation?.id],
        queryFn: () => orpcClient.invoices.getByConsultationId({ consultationId: latestConsultation!.id }),
        enabled: isOpen && !!latestConsultation?.id,
    });

    useEffect(() => {
        if (!isOpen) return;
        const pending = readPendingRequest(requestKey);
        if (pending) {
            setAmountToPay(pending.amount);
        } else if (invoice) {
            setAmountToPay(Math.max(invoice.total - invoice.paid, 0));
            if (invoice.consultation_type_id) setSelectedTypeId(invoice.consultation_type_id.toString());
        } else if (isStandaloneSecretary && defaultType) {
            setSelectedTypeId(defaultType.id.toString());
            setAmountToPay(defaultType.amount);
        } else {
            setAmountToPay('');
            setSelectedTypeId('');
        }
    }, [isOpen, invoice, requestKey, isStandaloneSecretary, defaultType?.id, defaultType?.amount]);

    useEffect(() => {
        if (isStandaloneSecretary && !invoice && selectedTypeId) {
            const type = consultationTypes.find(t => t.id.toString() === selectedTypeId);
            if (type) setAmountToPay(type.amount);
        }
    }, [selectedTypeId, invoice, consultationTypes, isStandaloneSecretary]);

    const currentAmount = typeof amountToPay === 'number' ? amountToPay : 0;
    const originalAmount = invoice ? invoice.total : (consultationTypes.find(t => t.id.toString() === selectedTypeId)?.amount || 0);
    const previousPaid = invoice?.paid || 0;
    // An uncertain receipt may already be included in paid; never subtract it again.
    const remainingAfterPayment = Math.max(0, originalAmount - previousPaid - (hasPendingRequest ? 0 : currentAmount));
    const isPartial = remainingAfterPayment > 0;
    const paymentStatus: 'paid' | 'creance' = isPartial ? 'creance' : 'paid';
    const blockedReason = isStandaloneSecretary ? undefined
        : consultationsError || invoiceError ? 'Impossible de charger la consultation ou la facture. Réessayez.'
        : !latestConsultation ? 'En attente d’une consultation du jour confirmée par le médecin.'
        : !invoice ? 'Le médecin doit confirmer la facturation avant l’encaissement.'
        : Boolean(appointmentId) === Boolean(waitlistId) ? 'Sélectionnez le rendez-vous à encaisser.'
        : undefined;

    const payMutation = useMutation({
        mutationFn: async () => {
            if (!isStandaloneSecretary) {
                let input = readPendingRequest(requestKey);
                if (!input) {
                    if (blockedReason || !latestConsultation || !invoice) throw new Error(blockedReason || 'Facture indisponible.');
                    if (amountToPay === '' || !Number.isFinite(currentAmount) || currentAmount < 0 || currentAmount > Math.max(0, invoice.total - invoice.paid)) {
                        throw new Error('Saisissez un montant compris entre zéro et le solde restant.');
                    }
                    input = RecordVisitPaymentSchema.parse({
                        requestId: crypto.randomUUID(), invoiceId: invoice.id, consultationId: latestConsultation.id,
                        patientId, appointmentId, waitlistId, amount: currentAmount,
                    });
                    // Persist before sending: a lost response must not become a second receipt.
                    sessionStorage.setItem(requestKey, JSON.stringify(input));
                }
                setHasPendingRequest(true);
                const result = await orpcClient.invoices.recordVisitPayment(input);
                if (result?.success === false) {
                    // An explicit host rejection guarantees no commit; a network error does not.
                    sessionStorage.removeItem(requestKey);
                    setHasPendingRequest(false);
                    queryClient.invalidateQueries({ queryKey: ['invoice'] });
                    queryClient.invalidateQueries({ queryKey: ['consultations', 'list', patientId] });
                    throw new Error(result && 'error' in result ? String(result.error) : 'Échec du paiement.');
                }
                if (result?.success !== true || !['paid', 'creance'].includes(result.state)) {
                    throw new Error('Réponse de paiement incertaine. Réessayez pour vérifier le même encaissement.');
                }
                sessionStorage.removeItem(requestKey);
                setHasPendingRequest(false);
                return result.state;
            }

            // Preserve the existing standalone secretary flow. LAN checkout never enters it.
            let targetConsultationId = latestConsultation?.id;
            const payment = { amount: originalAmount, type: 'standard', method: 'cash', consultation_type_id: selectedTypeId ? parseInt(selectedTypeId) : undefined };
            if (!targetConsultationId) {
                const created = await orpcClient.consultations.create({ patient_id: patientId, date: getLocalISOString(), status: 'completed', payment });
                if (!created) throw new Error('Échec de la création de la facture.');
                targetConsultationId = created.id;
            } else if (!invoice) {
                const saved = await orpcClient.consultations.update({ id: targetConsultationId, updates: { patient_id: patientId, status: 'completed', payment } });
                if (!saved?.success) throw new Error('Échec de la sauvegarde de la facture.');
            }
            const targetInvoice = invoice || await orpcClient.invoices.getByConsultationId({ consultationId: targetConsultationId });
            if (!targetInvoice) throw new Error('Facture introuvable.');
            const saved = await orpcClient.invoices.update({ id: targetInvoice.id, updates: { paid: Math.min(originalAmount, previousPaid + currentAmount), patient_id: patientId } });
            if (!saved?.success) throw new Error('Échec du paiement.');
            if (appointmentId) {
                await orpcClient.appointments.update({ id: appointmentId, updates: { state: paymentStatus } });
            } else if (waitlistId) {
                const updated = await orpcClient.waitlist.updateStatus({ id: waitlistId, state: paymentStatus });
                if (!updated?.success) throw new Error('Échec de la mise à jour du rendez-vous.');
            }
            return paymentStatus;
        },
        onSuccess: (state) => {
            toast({ title: 'Paiement Enregistré', description: `Statut: ${state === 'creance' ? 'Créance (Partiel)' : 'Payé'}` });
            for (const resource of ['appointments', 'waitlist', 'invoice', 'invoices', 'consultations', 'resume']) {
                queryClient.invalidateQueries({ queryKey: [resource] });
            }
            onPaymentComplete?.();
            onClose();
        },
        onError: (err) => {
            toast({ title: 'Erreur', description: err instanceof Error ? err.message : 'Échec du paiement.', variant: 'destructive' });
        },
    });

    return {
        latestConsultation, invoice, amountToPay, setAmountToPay, notes, setNotes,
        isLoading: isLoadingConsultations || isLoadingInvoice,
        paymentStatus, isPartial, originalAmount, previousPaid, remainingAfterPayment, payMutation,
        nextAppt: latestConsultation?.clinical_exam?.nextAppointment,
        consultationTypes, selectedTypeId, setSelectedTypeId, isInvoiceMissing: !invoice,
        blockedReason, hasPendingRequest, isStandaloneSecretary,
        canPay: hasPendingRequest || (!blockedReason && amountToPay !== '' && Number.isFinite(currentAmount) && currentAmount >= 0 && currentAmount <= Math.max(0, originalAmount - previousPaid)),
    };
}
