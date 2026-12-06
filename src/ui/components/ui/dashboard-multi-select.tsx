import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/components/ui/popover';
import { cn } from '@/ui/lib/utils';
import type { OptionType } from './dashboard-select';

interface DashboardMultiSelectProps {
    value: string;
    onChange: (value: string) => void;
    options: OptionType[];
    placeholder: string;
    disabled?: boolean;
    className?: string;
}

/** Keep existing string storage/document contracts; alternatives are expressed as French “ou”. */
export function DashboardMultiSelect({ value, onChange, options, placeholder, disabled, className }: DashboardMultiSelectProps) {
    const [search, setSearch] = useState('');
    const selected = [...new Set((value || '').split(/\s+ou\s+|,\s*/i).map(item => item.trim()).filter(Boolean))];
    const choices = [...options.filter(option => option.value), ...selected.filter(item => !options.some(option => option.value === item)).map(item => ({ value: item, label: item }))];
    const toggle = (item: string) => onChange((selected.includes(item) ? selected.filter(current => current !== item) : [...selected, item]).join(' ou '));
    const add = () => {
        const item = search.trim();
        if (item && !selected.includes(item)) onChange([...selected, item].join(' ou '));
        setSearch('');
    };
    return (
        <Popover onOpenChange={() => setSearch('')}>
            <PopoverTrigger asChild>
                <button type="button" disabled={disabled} aria-label={placeholder} title={value || placeholder}
                    className={cn('flex w-full min-w-0 items-center justify-between gap-1 rounded-md border border-slate-200 bg-white/80 text-left font-bold text-slate-900 shadow-sm hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:cursor-not-allowed disabled:opacity-50', className)}
                    style={{ minHeight: 'var(--dash-h)', paddingInline: 'var(--dash-input-p)', fontSize: 'calc(var(--dash-label) + 1px)' }}>
                    <span className={cn('truncate', !value && 'text-slate-400')}>{value || placeholder}</span>
                    <ChevronDown aria-hidden="true" className="h-3 w-3 shrink-0" />
                </button>
            </PopoverTrigger>
            <PopoverContent className="z-[100] w-64 p-2" align="start">
                <input aria-label={`Rechercher ou ajouter : ${placeholder}`} placeholder="Rechercher ou ajouter…" value={search}
                    onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add(); } }}
                    className="mb-2 w-full rounded border border-slate-200 p-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400" />
                <div className="max-h-56 overflow-y-auto">
                    {choices.filter(option => option.label.toLowerCase().includes(search.toLowerCase())).map(option => (
                        <label key={option.value} className="flex cursor-pointer items-center gap-2 rounded p-2 text-sm hover:bg-slate-50">
                            <input type="checkbox" checked={selected.includes(option.value)} onChange={() => toggle(option.value)} className="h-4 w-4 accent-slate-700" />
                            <span>{option.label}</span>
                        </label>
                    ))}
                </div>
                {search.trim() && !choices.some(option => option.value === search.trim()) && <button type="button" onClick={add} className="mt-1 w-full rounded p-2 text-left text-sm font-medium hover:bg-slate-50">Ajouter « {search.trim()} »</button>}
                {selected.length > 0 && <button type="button" onClick={() => onChange('')} className="mt-2 w-full border-t p-2 text-left text-xs text-slate-600 hover:text-slate-900">Tout désélectionner</button>}
            </PopoverContent>
        </Popover>
    );
}
