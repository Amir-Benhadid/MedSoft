import {
    Sheet,
    SheetContent,
    SheetHeader,
    SheetTitle,
    SheetDescription,
} from "@/ui/components/ui/sheet";
import { ScrollArea } from "@/ui/components/ui/scroll-area";
import { format } from "date-fns";
import { fr } from "date-fns/locale";
import { cn } from "@/ui/lib/utils";
import { Button } from "@/ui/components/ui/button";
import { Calendar } from "lucide-react";

interface HistoryTreatment {
    name?: string;
    customName?: string;
}

interface ConsultationHistoryItem {
    id: string;
    date: string;
    type: string;
    status: string;
    clinical_exam?: { diagnosis?: string };
    prescription?: { treatments?: HistoryTreatment[] };
    documents_data?: unknown;
}

interface OrdonnanceDocuments {
    printPrescriptionData?: { treatments?: HistoryTreatment[] };
    unifiedDocumentsState?: { printStates?: { printPrescriptionData?: { treatments?: HistoryTreatment[] } } };
}

/** The Ordonnance (documents section) is what gets printed; older consultations only have `prescription`. */
function getOrdonnanceTreatments(c: ConsultationHistoryItem): HistoryTreatment[] {
    const docs = c.documents_data as OrdonnanceDocuments | undefined;
    const treatments = docs?.unifiedDocumentsState?.printStates?.printPrescriptionData?.treatments
        ?? docs?.printPrescriptionData?.treatments
        ?? c.prescription?.treatments
        ?? [];
    // The form keeps newest first; list them in prescription order like the printed ordonnance.
    return [...treatments].reverse().filter(t => (t.name || t.customName)?.trim());
}

function TreatmentHistory({ consultations }: { consultations: ConsultationHistoryItem[] }) {
    const prescriptions = consultations
        .map(c => ({ id: c.id, date: c.date, treatments: getOrdonnanceTreatments(c) }))
        .filter(p => p.treatments.length > 0)
        .sort((a, b) => b.date.localeCompare(a.date));

    return (
        <div className="min-h-0 flex flex-col">
            <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2 bg-white">
                <div className="h-1.5 w-1.5 rounded-full shrink-0 bg-emerald-500" />
                <h3 className="font-bold text-[11px] text-slate-600 uppercase tracking-wider">Traitements</h3>
            </div>
            <ScrollArea className="flex-1 bg-slate-50/30">
                <div className="p-2 flex flex-col gap-0.5">
                    {prescriptions.length === 0 ? (
                        <div className="flex items-center justify-center py-6 text-slate-400 text-[11px]">
                            Aucun traitement prescrit
                        </div>
                    ) : prescriptions.map(({ id, date, treatments }) => (
                        <div key={id} className="flex items-baseline gap-2 px-3 py-1.5 rounded text-[11px] hover:bg-slate-500/5 transition-colors">
                            <span className="font-bold text-slate-600 tabular-nums shrink-0">
                                {format(new Date(date), "d MMM yyyy", { locale: fr })}:
                            </span>
                            <span className="text-slate-800 font-semibold min-w-0 break-words">
                                {treatments.map(t => t.name || t.customName).join(' · ')}
                            </span>
                        </div>
                    ))}
                </div>
            </ScrollArea>
        </div>
    );
}

/** Groups per-consultation entries by day, most recent first. */
function groupByDay(consultations: ConsultationHistoryItem[], pick: (c: ConsultationHistoryItem) => string[]) {
    const dateMap = new Map<string, string[]>();
    for (const c of consultations) {
        const values = pick(c).map(v => v.trim()).filter(Boolean);
        if (values.length === 0) continue;
        const dateKey = format(new Date(c.date), "yyyy-MM-dd");
        dateMap.set(dateKey, [...(dateMap.get(dateKey) || []), ...values]);
    }
    return Array.from(dateMap.entries()).sort((a, b) => b[0].localeCompare(a[0]));
}

function HistoryByDate({ title, dotClassName, emptyLabel, separator, wrap, entries }: {
    title: string;
    dotClassName: string;
    emptyLabel: string;
    separator: string;
    wrap?: boolean;
    entries: Array<[string, string[]]>;
}) {
    return (
        <div className="min-h-0 flex flex-col">
            <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2 bg-white">
                <div className={cn("h-1.5 w-1.5 rounded-full shrink-0", dotClassName)} />
                <h3 className="font-bold text-[11px] text-slate-600 uppercase tracking-wider">{title}</h3>
            </div>
            <ScrollArea className="flex-1 bg-slate-50/30">
                <div className="p-2 flex flex-col gap-0.5">
                    {entries.length === 0 ? (
                        <div className="flex items-center justify-center py-6 text-slate-400 text-[11px]">
                            {emptyLabel}
                        </div>
                    ) : entries.map(([dateKey, values]) => (
                        <div
                            key={dateKey}
                            className="flex items-baseline gap-2 px-3 py-1.5 rounded text-[11px] hover:bg-slate-500/5 transition-colors"
                        >
                            <span className="font-bold text-slate-600 tabular-nums shrink-0">
                                {format(new Date(dateKey + "T12:00:00"), "d MMM yyyy", { locale: fr })}:
                            </span>
                            <span className={cn("text-slate-700 min-w-0", wrap ? "whitespace-pre-line break-words" : "truncate")} title={values.join(separator)}>
                                {values.join(separator)}
                            </span>
                        </div>
                    ))}
                </div>
            </ScrollArea>
        </div>
    );
}

interface HistorySheetProps {
    isOpen: boolean;
    onOpenChange: (open: boolean) => void;
    consultations: ConsultationHistoryItem[];
    currentConsultationId: string | null;
    onSelectConsultation: (consultation: any) => void;
    isSwitchingConsultation?: boolean;
    onCreateConsultation?: () => void;
    showCreate?: boolean;
}

export function HistorySheet({
    isOpen,
    onOpenChange,
    consultations,
    currentConsultationId,
    onSelectConsultation,
    isSwitchingConsultation = false,
    onCreateConsultation,
    showCreate = true,
}: HistorySheetProps) {
    return (
        <Sheet open={isOpen} onOpenChange={onOpenChange}>
            <SheetContent side="left" overlayClassName="bg-transparent" className="w-full sm:max-w-none lg:w-1/2 p-0 flex flex-col gap-0 border-r shadow-2xl">
                <SheetHeader className="px-3 py-2.5 pr-14 border-b bg-white shrink-0 flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="flex flex-col">
                        <SheetTitle className="flex items-center gap-2 text-base text-slate-800">
                            <Calendar className="w-4 h-4 text-slate-500" />
                            <span>Historique</span>
                        </SheetTitle>
                        <SheetDescription className="hidden">
                            Consultez l'historique des consultations et traitements.
                        </SheetDescription>
                    </div>

                    {showCreate && (
                        <Button
                            size="sm"
                            onClick={onCreateConsultation}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold h-8 max-w-full px-4 rounded-lg shadow-sm self-start sm:self-auto"
                        >
                            Nouvelle Consultation
                        </Button>
                    )}
                </SheetHeader>

                <div className="flex-1 grid grid-rows-[6fr_4fr] min-h-0 gap-0 bg-slate-50/50">
                    {/* Top: Consultation List - Compact like PatientListView */}
                    <div className="min-h-0 relative border-b border-slate-200/60 transition-all">
                        <ScrollArea className="h-full">
                            <div className="p-3 flex flex-col gap-2">
                                {consultations.length === 0 ? (
                                    <div className="flex flex-col items-center justify-center py-16 text-slate-400 space-y-3">
                                        <Calendar className="w-8 h-8 opacity-30" />
                                        <p className="text-sm font-medium">Aucun historique disponible</p>
                                    </div>
                                ) : (
                                    consultations.map((consultation) => {
                                        const isCurrent = consultation.id === currentConsultationId;
                                        const date = new Date(consultation.date);
                                        const isCompleted = consultation.status === 'completed';

                                        // Code colors: emerald for completed, amber for in progress, blue for selected
                                        const baseBg = isCurrent ? "bg-blue-500/15" : isCompleted ? "bg-emerald-500/10" : "bg-amber-500/10";
                                        const borderColor = isCurrent ? "border-blue-500" : isCompleted ? "border-emerald-300" : "border-amber-300";
                                        const hoverBorder = isCurrent ? "" : "hover:border-blue-400";
                                        const textColor = isCurrent ? "text-blue-900" : isCompleted ? "text-emerald-800" : "text-amber-800";
                                        const secondaryColor = isCurrent ? "text-blue-700/80" : isCompleted ? "text-emerald-600/80" : "text-amber-600/80";

                                        return (
                                            <div
                                                key={consultation.id}
                                                onClick={() => !isCurrent && !isSwitchingConsultation && onSelectConsultation(consultation)}
                                                className={cn(
                                                    "flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer transition-all border-2",
                                                    baseBg,
                                                    isSwitchingConsultation && !isCurrent && "pointer-events-none opacity-70",
                                                    isCurrent ? "border-blue-500 shadow-md cursor-default" : cn(borderColor, hoverBorder, "hover:shadow-sm")
                                                )}
                                            >
                                                {/* Status color dot */}
                                                <div className={cn(
                                                    "h-2 w-2 rounded-full shrink-0",
                                                    isCompleted ? "bg-emerald-500" : "bg-amber-500"
                                                )} />

                                                {/* Date */}
                                                <span className={cn("font-bold text-sm truncate flex-1 min-w-0 tabular-nums", textColor)}>
                                                    {format(date, "d MMM yyyy", { locale: fr })}
                                                </span>

                                                {/* Time */}
                                                <span className={cn("text-xs font-bold tabular-nums shrink-0", secondaryColor)}>
                                                    {format(date, "HH:mm")}
                                                </span>

                                                {/* Type */}
                                                <span className={cn("text-xs capitalize truncate shrink-0", secondaryColor)}>
                                                    {consultation.type}
                                                </span>
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        </ScrollArea>
                    </div>

                    {/* Bottom: diagnostics and treatments by date */}
                    <div className="min-h-0 bg-white grid grid-rows-2 sm:grid-rows-1 sm:grid-cols-2 border-t border-slate-200 z-10 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
                        <HistoryByDate
                            title="Diagnostics"
                            dotClassName="bg-indigo-500"
                            emptyLabel="Aucun diagnostic enregistré"
                            separator="; "
                            wrap
                            entries={groupByDay(consultations, c => [c.clinical_exam?.diagnosis || ''])}
                        />
                        <TreatmentHistory consultations={consultations} />
                    </div>
                </div>
            </SheetContent>
        </Sheet>
    );
}
