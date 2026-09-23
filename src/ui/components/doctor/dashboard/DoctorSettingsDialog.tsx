import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/ui/components/ui/dialog";
import { Button } from "@/ui/components/ui/button";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "@/ui/components/ui/alert-dialog";
import { Trash2, AlertTriangle, Settings, Database, RefreshCw, Volume2 } from "lucide-react";
import { useState } from "react";
import { ALARM_TONES, AlarmSettings, getAlarmSettings, playAlarmTone, saveAlarmSettings } from "@/ui/lib/sound";

interface DoctorSettingsDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export function DoctorSettingsDialog({ open, onOpenChange }: DoctorSettingsDialogProps) {
    const [isResetting, setIsResetting] = useState(false);
    const [isSeedingConversion, setIsSeedingConversion] = useState(false);
    const [conversionMessage, setConversionMessage] = useState<string | null>(null);
    const [alarmSettings, setAlarmSettings] = useState<AlarmSettings>(getAlarmSettings);

    const updateAlarmSettings = (updates: Partial<AlarmSettings>) => {
        const nextSettings = { ...alarmSettings, ...updates };
        setAlarmSettings(nextSettings);
        saveAlarmSettings(nextSettings);
        playAlarmTone(nextSettings.tone);
    };

    const handleFactoryReset = async () => {
        setIsResetting(true);
        try {
            await window.electronAPI.factoryReset();
        } catch (error) {
            console.error("Factory reset failed:", error);
            setIsResetting(false);
        }
    };

    const handleSeedLentilleConversion = async () => {
        setIsSeedingConversion(true);
        setConversionMessage(null);
        try {
            const result = await window.electronAPI.seedLentilleConversion();
            setConversionMessage(result.success ? result.message : result.message);
        } catch (error) {
            console.error("Seed lentille conversion failed:", error);
            setConversionMessage("Erreur lors du seed lentille_conv.");
        } finally {
            setIsSeedingConversion(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Settings className="w-5 h-5" />
                        Paramètres Docteur
                    </DialogTitle>
                    <DialogDescription>
                        Configuration et maintenance de l'application.
                    </DialogDescription>
                </DialogHeader>

                <div className="py-4 space-y-4">
                    {/* Alarm */}
                    <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-4">
                        <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2 mb-2">
                            <Volume2 className="w-4 h-4" />
                            Alarme d'appel
                        </h3>
                        <p className="text-sm text-slate-600 mb-3">
                            Choisissez la tonalité utilisée lorsque la secrétaire appelle le médecin.
                        </p>
                        <div className="flex items-center gap-2">
                            <select
                                value={alarmSettings.tone}
                                onChange={(event) => updateAlarmSettings({ tone: event.target.value as AlarmSettings['tone'] })}
                                className="h-10 flex-1 rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                            >
                                {ALARM_TONES.map((tone) => (
                                    <option key={tone.id} value={tone.id}>{tone.label}</option>
                                ))}
                            </select>
                            <Button
                                type="button"
                                variant="outline"
                                onClick={() => playAlarmTone(alarmSettings.tone)}
                                className="gap-2 bg-white"
                            >
                                <Volume2 className="w-4 h-4" />
                                Tester
                            </Button>
                        </div>
                        <div className="mt-3 rounded-md border border-blue-100 bg-white/70 p-3">
                            <div className="flex items-center justify-between gap-3">
                                <label htmlFor="alarm-volume" className="text-xs font-medium text-slate-600">
                                    Volume de l'alarme
                                </label>
                                <span className="text-xs font-semibold text-blue-700">{alarmSettings.volume}%</span>
                            </div>
                            <input
                                id="alarm-volume"
                                type="range"
                                min="0"
                                max="100"
                                step="5"
                                value={alarmSettings.volume}
                                onChange={(event) => updateAlarmSettings({ volume: Number(event.target.value) })}
                                aria-label="Volume de l'alarme"
                                className="mt-2 h-2 w-full cursor-pointer accent-blue-600"
                            />
                            <div className="mt-1 flex justify-between text-[11px] text-slate-400">
                                <span>Muet</span>
                                <span>Plus fort</span>
                            </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2 mt-3">
                            <label className="text-xs font-medium text-slate-600">
                                Bips par alerte
                                <select
                                    value={alarmSettings.beeps}
                                    onChange={(event) => updateAlarmSettings({ beeps: Number(event.target.value) })}
                                    className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-white px-2 text-sm text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                                >
                                    {[1, 2, 3, 4].map((count) => <option key={count} value={count}>{count}</option>)}
                                </select>
                            </label>
                            <label className="text-xs font-medium text-slate-600">
                                Répétition
                                <select
                                    value={alarmSettings.intervalMs}
                                    onChange={(event) => updateAlarmSettings({ intervalMs: Number(event.target.value) })}
                                    className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-white px-2 text-sm text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                                >
                                    <option value={1000}>Chaque seconde</option>
                                    <option value={2000}>Toutes les 2 secondes</option>
                                    <option value={3000}>Toutes les 3 secondes</option>
                                    <option value={5000}>Toutes les 5 secondes</option>
                                </select>
                            </label>
                        </div>
                    </div>

                    {/* Seed Medicines */}
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                        <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2 mb-2">
                            <Database className="w-4 h-4" />
                            Base de données
                        </h3>
                        <p className="text-sm text-slate-600 mt-4 mb-2">
                            Remplit la table de conversion lentilles (lunettes ↔ lentilles de contact) avec les valeurs de référence.
                        </p>
                        <Button
                            variant="outline"
                            className="w-full gap-2"
                            onClick={handleSeedLentilleConversion}
                            disabled={isSeedingConversion}
                        >
                            <RefreshCw className="w-4 h-4" />
                            {isSeedingConversion ? "Seed en cours..." : "Seed table lentille_conv"}
                        </Button>
                        {conversionMessage && (
                            <p className={`text-sm mt-3 ${conversionMessage.startsWith("Erreur") || conversionMessage.includes("n'existe pas") || conversionMessage.includes("introuvable") ? "text-red-600" : "text-green-700"}`}>
                                {conversionMessage}
                            </p>
                        )}
                    </div>

                    {/* Danger Zone */}
                    <div className="rounded-lg border border-red-200 bg-red-50 p-4">
                        <h3 className="text-sm font-semibold text-red-900 flex items-center gap-2 mb-2">
                            <AlertTriangle className="w-4 h-4" />
                            Zone de Danger
                        </h3>
                        <p className="text-sm text-red-700 mb-4">
                            La réinitialisation supprimera définitivement toutes les données, configurations et la base de données de cet ordinateur. L'application redémarrera comme lors de la première installation.
                        </p>

                        <AlertDialog>
                            <AlertDialogTrigger asChild>
                                <Button variant="destructive" className="w-full gap-2">
                                    <Trash2 className="w-4 h-4" />
                                    Réinitialiser l'application
                                </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                                <AlertDialogHeader>
                                    <AlertDialogTitle>Êtes-vous absolument sûr ?</AlertDialogTitle>
                                    <AlertDialogDescription>
                                        Cette action est irréversible. Elle supprimera définitivement la base de données locale et la configuration de l'application.
                                    </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                    <AlertDialogCancel>Annuler</AlertDialogCancel>
                                    <AlertDialogAction
                                        onClick={handleFactoryReset}
                                        className="bg-red-600 hover:bg-red-700 text-white"
                                        disabled={isResetting}
                                    >
                                        {isResetting ? "Réinitialisation..." : "Confirmer la réinitialisation"}
                                    </AlertDialogAction>
                                </AlertDialogFooter>
                            </AlertDialogContent>
                        </AlertDialog>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
