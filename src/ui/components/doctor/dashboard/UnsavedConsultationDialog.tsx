import { Button } from '@/ui/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/ui/components/ui/dialog';

interface UnsavedConsultationDialogProps {
    open: boolean;
    isSaving: boolean;
    onSave: () => void;
    onDiscard: () => void;
    onCancel: () => void;
}

export function UnsavedConsultationDialog({
    open,
    isSaving,
    onSave,
    onDiscard,
    onCancel,
}: UnsavedConsultationDialogProps) {
    return (
        <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && onCancel()}>
            <DialogContent className="sm:max-w-[425px]">
                <DialogHeader>
                    <DialogTitle>Modifications non enregistrées</DialogTitle>
                    <DialogDescription className="text-sm text-slate-500 mt-2">
                        Voulez-vous enregistrer les modifications avant de changer de consultation ?
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-2 mt-4 w-full">
                    <Button
                        onClick={onSave}
                        disabled={isSaving}
                        className="w-full bg-blue-600 hover:bg-blue-700 text-white"
                    >
                        {isSaving ? 'Enregistrement...' : 'Enregistrer et changer'}
                    </Button>
                    <Button
                        variant="destructive"
                        onClick={onDiscard}
                        disabled={isSaving}
                        className="w-full bg-red-600 hover:bg-red-700 text-white"
                    >
                        Changer sans enregistrer
                    </Button>
                    <Button
                        variant="outline"
                        onClick={onCancel}
                        disabled={isSaving}
                        className="w-full"
                    >
                        Annuler
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
