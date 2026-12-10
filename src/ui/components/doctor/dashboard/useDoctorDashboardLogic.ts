import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { orpcClient } from '@/ui/lib/orpc/client';
import { useToast } from "@/ui/hooks/use-toast";
import { runSyncDocuments, useConsultationStore } from '@/ui/store/consultationStore';
import { useConsultationTypes } from '@/ui/hooks/useConsultationTypes';
import { getLocalTodayDate, getDayRangeEncoded, getLocalISOString } from '@/ui/lib/time';
import { useNavigate } from '@tanstack/react-router';
import { getConsultationDraft, useConsultationAutosave } from '@/ui/hooks/useConsultationAutosave';

interface UseDoctorDashboardLogicProps {
    patientId: string;
    consultationId?: string;
    action?: 'view' | 'consultation';
    entrySource?: 'shared_record';
    onBack?: () => void;
    mode?: 'normal' | 'radiography';
}

export function useDoctorDashboardLogic({ patientId, consultationId, action, entrySource, onBack, mode = 'normal' }: UseDoctorDashboardLogicProps) {
    const queryClient = useQueryClient();
    const { toast } = useToast();
    const navigate = useNavigate({ from: '/doctor' });

    // Store actions
    const setPatientId = useConsultationStore(state => state.setPatientId);
    const setPatient = useConsultationStore(state => state.setPatient);
    const reset = useConsultationStore(state => state.reset);
    const loadConsultation = useConsultationStore(state => state.loadConsultation);

    // Current ID tracking from store
    const loadedConsultationId = useConsultationStore(state => state.consultationId);

    const [currentConsultationId, setCurrentConsultationId] = useState<string | null>(consultationId || null);
    const { data: consultationTypes = [] } = useConsultationTypes();
    const [isFinishSheetOpen, setIsFinishSheetOpen] = useState(false);
    const [isHistoryOpen, setIsHistoryOpen] = useState(false);
    const [isSwitchingConsultation, setIsSwitchingConsultation] = useState(false);
    const [pendingConsultationSwitch, setPendingConsultationSwitch] = useState<any | null>(null);
    const isSharedRecordFlow = entrySource === 'shared_record';

    // Fetch Patient Details
    const { data: patient, isLoading: isPatientLoading } = useQuery({
        queryKey: ['patients', 'get', patientId],
        queryFn: () => orpcClient.patients.get({ id: patientId }),
        enabled: !!patientId
    });

    // Initialize Store
    useEffect(() => {
        setPatientId(patientId);
        if (patient) setPatient(patient);
    }, [patientId, patient, setPatientId, setPatient]);

    // Cleanup on unmount
    useEffect(() => {
        return () => reset();
    }, [reset]);

    // 1. Fetch Today's or Selected Consultation
    // We use a query to find the correct consultation to display
    const { data: consultationData, isLoading: isConsultationLoading } = useQuery({
        queryKey: ['consultations', 'active', patientId, mode, consultationId, action, entrySource],
        queryFn: async () => {
            // Logic 0: If specific ID requested in URL, fetch that strictly
            if (consultationId) {
                const all = await orpcClient.consultations.listByPatient({ patientId });
                const found = all.find(c => c.id === consultationId);
                if (found) return found;
            }

            const consultations = await orpcClient.consultations.listByPatient({ patientId });
            const today = getLocalTodayDate();
            const { start, end } = getDayRangeEncoded(today);

            // Logic 1: Find existing today's consultation (PRIORITY)
            // We search for ANY pending consultation for this patient today.
            // If we are in 'radiography' mode, we look for that type first, but fallback to standard if it's all we have.
            const targetType = mode === 'radiography' ? 'Radiography' : 'Consultation';
            
            // Search for EXACT match (type + pending)
            let specificToday = consultations.find(c => {
                const isWithinRange = (c.date >= start && c.date <= end) || c.date === today;
                const isCorrectType = (c.type === targetType || (!c.type && targetType === 'Consultation'));
                return isWithinRange && isCorrectType && c.status === 'pending' && !c.exclude_from_stats;
            });

            // Fallback: Search for ANY pending match today regardless of type if we are in 'consultation' action
            if (!specificToday && action === 'consultation' && !isSharedRecordFlow) {
                specificToday = consultations.find(c => {
                    const isWithinRange = (c.date >= start && c.date <= end) || c.date === today;
                    return isWithinRange && c.status === 'pending' && !c.exclude_from_stats;
                });
            }

            if (specificToday) {
                // The secretary may have pre-filled this consultation without starting the visit.
                if (action === 'consultation' && !isSharedRecordFlow) {
                    try {
                        await orpcClient.consultations.startVisit({ id: specificToday.id });
                    } catch (err) {
                        console.error('Failed to start visit:', err);
                    }
                }
                return specificToday;
            }

            const completedToday = consultations.find(c => {
                const isWithinRange = (c.date >= start && c.date <= end) || c.date === today;
                const isCorrectType = (c.type === targetType || (!c.type && targetType === 'Consultation'));
                return isWithinRange && isCorrectType && c.status === 'completed' && !c.exclude_from_stats;
            });

            if (completedToday) return completedToday;

            // Logic 2: Auto-create if action is 'consultation' (triggered from patient list)
            if (action === 'consultation') {
                try {
                    let visit: { appointment_id?: string; waitlist_id?: string } = {};
                    if (!isSharedRecordFlow) {
                        const today = getLocalTodayDate();
                        const { start, end } = getDayRangeEncoded(today);
                        
                        // Check if patient has an active appointment first
                        const appointments = await orpcClient.appointments.list({ start, end });
                        const eligibleAppointments = appointments.filter(a => a.patient_id === patientId && ['present', 'booked', 'in_consultation'].includes(a.state));
                        const activeAppt = eligibleAppointments.find(a => a.state === 'in_consultation') || eligibleAppointments[0];
                        
                        const waitlist = await orpcClient.waitlist.list({ start, end });
                         const entry = waitlist.find(w => w.patient_id === patientId && ['waiting', 'in_consultation', 'in_rehabilitation'].includes(w.state));

                        if (activeAppt) {
                            visit = { appointment_id: activeAppt.id };
                        } else if (entry) {
                            visit = { waitlist_id: entry.id };
                        } else {
                            const added = await orpcClient.waitlist.add({
                                patient_id: patientId,
                                state: 'waiting',
                                arrived_at: getLocalISOString(),
                                needs_dilation: false
                            });
                            visit = { waitlist_id: added.id };
                        }
                    }

                    const newConsultation = await orpcClient.consultations.create({
                        patient_id: patientId,
                        date: getLocalISOString(),
                        type: targetType,
                        status: 'pending',
                        exclude_from_stats: isSharedRecordFlow,
                        ...visit,
                    });
                    if (!newConsultation) return null;

                    // Success: Invalidate relevant queries
                    queryClient.invalidateQueries({ queryKey: ['consultations', 'list', patientId] });
                    return newConsultation;
                } catch (err) {
                    console.error('Failed to auto-create consultation:', err);
                    return null;
                }
            }

            // Logic 3: Fallback to the MOST RECENT consultation in history (for 'view' mode)
            if (consultations.length > 0) {
                return consultations[0];
            }

            return null;
        },
        enabled: !!patientId,
        staleTime: 0, 
        gcTime: 0, // Don't keep old consultation data in cache after unmounting
        refetchOnMount: 'always',
        refetchOnWindowFocus: false,
    });

    // 2. Fetch History (All Consultations)
    const { data: history = [], isLoading: isHistoryLoading, refetch: refetchHistory } = useQuery({
        queryKey: ['consultations', 'list', patientId],
        queryFn: async () => await orpcClient.consultations.listByPatient({ patientId }),
        enabled: !!patientId,
        staleTime: 0, // Always refresh history list on mount
    });

    const hasAnyTodayConsultation = (() => {
        const today = getLocalTodayDate();
        const { start, end } = getDayRangeEncoded(today);

        return history.some(c => {
            const isToday = (c.date >= start && c.date <= end) || c.date === today;
            return isToday;
        });
    })();

    // 3. Create Mutation (Manual)
    const createConsultationMutation = useMutation({
        mutationFn: async () => {
            if (hasAnyTodayConsultation) {
                throw new Error('Une consultation existe deja aujourd\'hui pour ce patient.');
            }

            let detectedType = mode === 'radiography' ? 'Radiography' : 'Consultation';
            let visit: { appointment_id?: string; waitlist_id?: string } = {};

            try {
                if (!isSharedRecordFlow) {
                    const today = getLocalTodayDate();
                    const { start, end } = getDayRangeEncoded(today);
                    
                    // Check if patient has an active appointment first
                    const appointments = await orpcClient.appointments.list({ start, end });
                    const eligibleAppointments = appointments.filter(a => a.patient_id === patientId && ['present', 'booked', 'in_consultation'].includes(a.state));
                    const activeAppt = eligibleAppointments.find(a => a.state === 'in_consultation') || eligibleAppointments[0];
                    
                    const waitlist = await orpcClient.waitlist.list({ start, end });
                     const entry = waitlist.find(w => w.patient_id === patientId && ['waiting', 'in_consultation', 'in_rehabilitation'].includes(w.state));
                    
                    if (activeAppt) {
                        visit = { appointment_id: activeAppt.id };
                        if (activeAppt.consultation_type_id) {
                            const types = await orpcClient.consultationTypes.list();
                            const cType = types.find(t => t.id === activeAppt.consultation_type_id);
                            if (cType?.nature === 'radiography') detectedType = 'Radiography';
                            else if (cType?.nature === 'normal') detectedType = 'Consultation';
                        }
                    } else if (entry) {
                        visit = { waitlist_id: entry.id };
                        if (entry.consultation_type_id) {
                            const types = await orpcClient.consultationTypes.list();
                            const cType = types.find(t => t.id === entry.consultation_type_id);
                            if (cType?.nature === 'radiography') detectedType = 'Radiography';
                            else if (cType?.nature === 'normal') detectedType = 'Consultation';
                        }
                    } else {
                        const added = await orpcClient.waitlist.add({
                            patient_id: patientId,
                            state: 'waiting',
                            arrived_at: getLocalISOString(),
                            needs_dilation: false
                        });
                        visit = { waitlist_id: added.id };
                    }
                }
            } catch (err) {
                console.error('Waitlist sync failed:', err);
                throw err;
            }

            const result = await orpcClient.consultations.create({
                patient_id: patientId,
                date: getLocalISOString(),
                type: detectedType,
                status: 'pending',
                exclude_from_stats: isSharedRecordFlow,
                ...visit,
            });

            if (!result) throw new Error("Erreur base de données lors de la création.");
            return result;
        },
        onSuccess: (newConsultation) => {
            toast({ title: "Nouvelle consultation créée" });
            
            // Refetch active query to switch to the new one
            queryClient.invalidateQueries({ queryKey: ['consultations', 'active', patientId] });
            queryClient.invalidateQueries({ queryKey: ['consultations', 'list', patientId] });
            
            // Navigate to the new ID to update URL
            navigate({
                search: (prev: any) => ({
                    ...prev,
                    consultationId: newConsultation.id,
                    mode: newConsultation.type === 'Radiography' ? 'radiography' : 'normal',
                    action: 'consultation'
                }),
                replace: true
            });
            
            setIsHistoryOpen(false);
            setCurrentConsultationId(newConsultation.id);
        },
        onError: (err: any) => {
            console.error('Failed to create consultation:', err);
            toast({ 
                title: "Erreur", 
                description: err.message || "Impossible de créer la consultation.", 
                variant: "destructive" 
            });
        }
    });

    // Auto-open History logic
    const [hasInitializedHistory, setHasInitializedHistory] = useState(false);
    useEffect(() => {
        setHasInitializedHistory(false);
    }, [patientId]);

    useEffect(() => {
        if (!isHistoryLoading && !isConsultationLoading && !hasInitializedHistory && history) {
            if (isSharedRecordFlow || history.length > 0 || !consultationData) {
                setIsHistoryOpen(true);
            }
            setHasInitializedHistory(true);
        }
    }, [isHistoryLoading, isConsultationLoading, history, hasInitializedHistory, isSharedRecordFlow, consultationData]);

    // Helper: Is active consultation Today?
    const activeConsultation = (history.find(c => c.id === currentConsultationId) || consultationData) as any;

    // 4. Synchronization and URL Locking
    useEffect(() => {
        // Init with fetched data
        if (!currentConsultationId && consultationData) {
            setCurrentConsultationId(consultationData.id);

            // CRITICAL: If we are viewing a consultation but the ID is not in the URL,
            // we must update the navigation state. This "locks" the session and 
            // prevents Logic 2 (Auto-create) from re-running on refetches.
            if (!consultationId) {
                navigate({
                    search: (prev: any) => ({
                        ...prev,
                        consultationId: consultationData.id,
                        action: 'consultation' // Ensure we stay in consultation mode
                    }),
                    replace: true // Use replace to not pollute browser history
                });
            }
        }

        // Initial Store Load
        // Load data if we have it and it's different from what's currently in the store
        if (consultationData && !isHistoryLoading && consultationData.id !== loadedConsultationId) {
            // Find previous consultation to carry over fields
            let previousConsultation: any = null;
            if (history && history.length > 0) {
                previousConsultation = history.find(c => c.id !== consultationData.id);
            }

            const mergedConsultation = {
                ...consultationData,
                left_eye: {
                    ...(consultationData.left_eye || {}),
                    pachymetry: consultationData.left_eye?.pachymetry || previousConsultation?.left_eye?.pachymetry || '',
                },
                right_eye: {
                    ...(consultationData.right_eye || {}),
                    pachymetry: consultationData.right_eye?.pachymetry || previousConsultation?.right_eye?.pachymetry || '',
                },
                clinical_exam: {
                    ...(consultationData.clinical_exam || {}),
                    generalMedicalHistory: consultationData.clinical_exam?.generalMedicalHistory || previousConsultation?.clinical_exam?.generalMedicalHistory || patient?.gen_ants || '',
                    ophthalmologicalHistory: consultationData.clinical_exam?.ophthalmologicalHistory || previousConsultation?.clinical_exam?.ophthalmologicalHistory || patient?.oph_ants || '',
                    profile: consultationData.clinical_exam?.profile || previousConsultation?.clinical_exam?.profile || '',
                }
            };

            loadConsultation(mergedConsultation);
            if (currentConsultationId !== consultationData.id) setCurrentConsultationId(consultationData.id);
        }
    }, [consultationData, currentConsultationId, loadConsultation, loadedConsultationId, patient, consultationId, history, isHistoryLoading]);

    // F3 Shortcut
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'F3') {
                e.preventDefault();
                if (isHistoryOpen) {
                    handleHistoryOpenChange(false);
                } else {
                    handleHistoryOpenChange(true);
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isHistoryOpen, handleHistoryOpenChange]);

    // 3. Finalize/Save Mutation
    const saveMutation = useMutation({
        scope: { id: 'consultation-save' },
        mutationFn: async ({ paymentData, finish, leave, abandon, autosave }: { paymentData?: any, finish: boolean, leave?: boolean, abandon?: boolean, switching?: boolean, autosave?: boolean }) => {
            if (!currentConsultationId) {
                toast({ title: "Action impossible", description: "Veuillez d'abord créer une consultation pour ce patient.", variant: "destructive" });
                throw new Error("No active consultation");
            }

            // Flush derived document fields before persisting the consultation.
            runSyncDocuments();

            // Get standard state
            const state = useConsultationStore.getState();
            if (state.consultationId !== currentConsultationId || state.patientId !== patientId) throw new Error('La consultation active a changé.');
            const draft = getConsultationDraft(state);
            const savedFingerprint = JSON.stringify(draft);

            const activeStatus = activeConsultation?.status === 'completed' ? 'completed' : 'pending';

            // Payload
            const payload: any = {
                ...draft,
                clinical_exam: {
                    ...state.clinicalExam,
                    dilatationRequired: state.dilatationRequired,
                    // Merge nextAppointment if provided in paymentData (from Finish Sheet)
                    ...((finish && paymentData?.nextAppointment) ? { nextAppointment: paymentData.nextAppointment } : {})
                },
                prescription: { treatments: state.prescriptions },
                documents_data: state.documentOverrides as any,
                patient_id: patientId,
                ...(!autosave ? { status: abandon ? 'abandoned' : (finish ? 'completed' : activeStatus) } : {}),

                ...(!autosave && paymentData ? { payment: {
                    amount: paymentData.amount,
                    type: paymentData.status,
                    method: 'cash',
                    consultation_type_id: paymentData.consultationType,
                } } : {}),
                ...(!autosave ? { exclude_from_stats: abandon ? true : Boolean(activeConsultation?.exclude_from_stats) } : {})
            };

            const result = await orpcClient.consultations.update({
                id: currentConsultationId,
                updates: payload
            });
            if (!result?.success) throw new Error('Échec de la sauvegarde de la consultation.');
            return { ...result, savedConsultationId: currentConsultationId, savedFingerprint };
        },
        onSuccess: (result, variables) => {
            const current = useConsultationStore.getState();
            if (current.consultationId === result.savedConsultationId && JSON.stringify(getConsultationDraft(current)) === result.savedFingerprint) {
                useConsultationStore.setState({ isDirty: false });
            }
            if (variables.autosave) {
                queryClient.invalidateQueries({ queryKey: ['consultations', 'list', patientId] });
                return;
            }
            const title = variables.abandon
                ? "Consultation abandonnée."
                : variables.finish ? "Consultation terminée." : "Sauvegardée.";
            toast({ title: "Succès", description: title });
            const shouldExitDashboard = !!onBack && !variables.switching && (variables.finish || variables.leave || variables.abandon || activeConsultation?.status === 'completed');

            queryClient.invalidateQueries({ queryKey: ['consultations', 'active', patientId] });
            queryClient.invalidateQueries({ queryKey: ['consultations', 'list', patientId] });
            
            queryClient.invalidateQueries({ queryKey: ['patients', 'get', patientId] });
            queryClient.invalidateQueries({ queryKey: ['appointments'] });
            queryClient.invalidateQueries({ queryKey: ['waitlist'] });
            queryClient.invalidateQueries({ queryKey: ['invoice'] });
            queryClient.invalidateQueries({ queryKey: ['invoices'] });
            queryClient.invalidateQueries({ queryKey: ['resume'] });
            if (shouldExitDashboard) onBack();
        },
        onError: (err: any, variables) => {
            if (variables.autosave) return; // Persistent header feedback, not repeated pop-up notifications.
            toast({ title: "Erreur", description: err.message || "Erreur lors de la sauvegarde.", variant: "destructive" });
            console.error('Failed to save consultation:', err);
        }
    });

    const autosaveStatus = useConsultationAutosave({
        consultationId: currentConsultationId, patientId,
        enabled: !!activeConsultation && activeConsultation.status !== 'abandoned' && !isFinishSheetOpen && !pendingConsultationSwitch && !isSwitchingConsultation,
        isSaving: saveMutation.isPending,
        save: () => saveMutation.mutateAsync({ finish: false, autosave: true }),
    });

    // Check if active consultation date is within Local Today range
    const isActiveConsultationToday = (() => {
        if (!activeConsultation?.date) return false; // Safety: default false if not loaded
        const today = getLocalTodayDate();
        const { start, end } = getDayRangeEncoded(today);
        return activeConsultation.date >= start && activeConsultation.date <= end;
    })();

    // Context Switching Logic
    const navigateToConsultation = (newConsultation: any) => {
        // Check Mode Compatability
        const newMode = (newConsultation.type === 'Radiography') ? 'radiography' : 'normal';

        // If mode is different, we MUST navigate. The Dashboard layout depends on URL mode.
        if (newMode !== mode) {
            navigate({
                search: (prev: any) => ({
                    ...prev,
                    mode: newMode,
                    consultationId: newConsultation.id
                })
            });
            // The nav will unmount us and remount. Store will reset.
            // On remount, `consultationId` in props will trigger simple fetch and load.
            return;
        }

        // Keep the URL in sync with the selected consultation.
        navigate({
            search: (prev: any) => ({
                ...prev,
                consultationId: newConsultation.id
            })
        });

        setIsHistoryOpen(false);
    };

    const handleSwitchConsultation = (newConsultation: any) => {
        if (!currentConsultationId || currentConsultationId === newConsultation.id) return;
        if (isSwitchingConsultation || saveMutation.isPending) return;

        if (useConsultationStore.getState().isDirty) {
            setPendingConsultationSwitch(newConsultation);
            return;
        }

        navigateToConsultation(newConsultation);
    };

    const handleSaveAndSwitch = async () => {
        if (!pendingConsultationSwitch || isSwitchingConsultation || saveMutation.isPending) return;

        const consultationToSwitchTo = pendingConsultationSwitch;
        setIsSwitchingConsultation(true);

        try {
            await saveMutation.mutateAsync({ finish: false, switching: true });
            setPendingConsultationSwitch(null);
            navigateToConsultation(consultationToSwitchTo);
        } catch {
            // Keep the dialog open so the doctor can retry or choose another action.
        } finally {
            setIsSwitchingConsultation(false);
        }
    };

    const handleDiscardAndSwitch = () => {
        if (!pendingConsultationSwitch || isSwitchingConsultation) return;

        const consultationToSwitchTo = pendingConsultationSwitch;
        useConsultationStore.setState({ isDirty: false });
        setPendingConsultationSwitch(null);
        navigateToConsultation(consultationToSwitchTo);
    };

    const handleCancelSwitch = () => {
        if (!isSwitchingConsultation) setPendingConsultationSwitch(null);
    };

    // Helper: Is ANY consultation for today (matched by type)?
    const hasTodayConsultation = (() => {
        const today = getLocalTodayDate();
        const { start, end } = getDayRangeEncoded(today);
        const targetType = mode === 'radiography' ? 'Radiography' : 'Consultation';
        
        return history.some(c => {
            const isToday = (c.date >= start && c.date <= end) || c.date === today;
            const isMatchingType = (c.type === targetType || (!c.type && targetType === 'Consultation'));
            return isToday && isMatchingType && !c.exclude_from_stats;
        });
    })();

    const requiresInitialConsultation = history.length === 0 && !consultationData && !currentConsultationId;

    function handleHistoryOpenChange(open: boolean) {
        if (!open && requiresInitialConsultation) {
            toast({
                title: 'Consultation requise',
                description: 'Creez une nouvelle consultation pour ce patient avant de fermer l\'historique.',
                variant: 'destructive'
            });
            return;
        }

        setIsHistoryOpen(open);
    }

    return {
        patient,
        isPatientLoading,
        consultationData,
        isConsultationLoading,
        saveMutation,
        autosaveStatus,
        // UI State
        consultationTypes,
        isFinishSheetOpen,
        setIsFinishSheetOpen,
        currentConsultationId,
        currentConsultationStatus: activeConsultation?.status,
        currentConsultationDate: activeConsultation?.date as string | undefined,
        isExcludedFromStats: Boolean(activeConsultation?.exclude_from_stats),
        // History Props
        isHistoryOpen,
        setIsHistoryOpen: handleHistoryOpenChange,
        requiresInitialConsultation,
        history,
        handleSwitchConsultation,
        pendingConsultationSwitch,
        handleSaveAndSwitch,
        handleDiscardAndSwitch,
        handleCancelSwitch,
        isSwitchingConsultation,
        isActiveConsultationToday,
        hasAnyTodayConsultation,
        hasTodayConsultation,
        createConsultationMutation
    };
}
