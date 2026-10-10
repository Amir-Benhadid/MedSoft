import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogTitle,
} from '@/ui/components/ui/alert-dialog';

describe('AlertDialog stacking', () => {
    it('renders above sheet layers', () => {
        render(
            <AlertDialog open>
                <AlertDialogContent>
                    <AlertDialogTitle>Confirm</AlertDialogTitle>
                    <AlertDialogDescription>Confirm this action</AlertDialogDescription>
                </AlertDialogContent>
            </AlertDialog>
        );

        expect(screen.getByRole('alertdialog')).toHaveClass('z-[100]');
        expect(document.querySelectorAll('.z-\\[100\\]')).toHaveLength(2);
    });
});
