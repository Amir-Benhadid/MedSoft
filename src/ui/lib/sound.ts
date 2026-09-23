/** Sound utilities for the doctor/secretary call alarm. */

export const ALARM_TONE_STORAGE_KEY = 'doctor_alarm_tone';

export const ALARM_TONES = [
    { id: 'classic', label: 'Classique' },
    { id: 'soft', label: 'Doux' },
    { id: 'urgent', label: 'Urgent' },
    { id: 'low', label: 'Grave' },
    { id: 'chime', label: 'Carillon' },
] as const;

export type AlarmTone = typeof ALARM_TONES[number]['id'];

let audioContext: AudioContext | null = null;

export interface AlarmSettings {
    tone: AlarmTone;
    beeps: number;
    intervalMs: number;
    volume: number;
}

const DEFAULT_ALARM_SETTINGS: AlarmSettings = {
    tone: 'classic',
    beeps: 1,
    intervalMs: 2000,
    volume: 50,
};

export function getAlarmTone(): AlarmTone {
    return getAlarmSettings().tone;
}

export function getAlarmSettings(): AlarmSettings {
    if (typeof window === 'undefined') return DEFAULT_ALARM_SETTINGS;

    try {
        const savedSettings = JSON.parse(window.localStorage.getItem(ALARM_TONE_STORAGE_KEY) || '{}');
        const tone = ALARM_TONES.some((option) => option.id === savedSettings.tone)
            ? savedSettings.tone as AlarmTone
            : DEFAULT_ALARM_SETTINGS.tone;
        const beeps = Number(savedSettings.beeps);
        const intervalMs = Number(savedSettings.intervalMs);
        const volume = Number(savedSettings.volume);

        return {
            tone,
            beeps: Number.isInteger(beeps) && beeps >= 1 && beeps <= 4 ? beeps : DEFAULT_ALARM_SETTINGS.beeps,
            intervalMs: [1000, 2000, 3000, 5000].includes(intervalMs) ? intervalMs : DEFAULT_ALARM_SETTINGS.intervalMs,
            volume: Number.isInteger(volume) && volume >= 0 && volume <= 100 ? volume : DEFAULT_ALARM_SETTINGS.volume,
        };
    } catch {
        return DEFAULT_ALARM_SETTINGS;
    }
}

export function saveAlarmSettings(settings: AlarmSettings) {
    window.localStorage.setItem(ALARM_TONE_STORAGE_KEY, JSON.stringify(settings));
    window.dispatchEvent(new Event('alarm-settings-update'));
}

export function playBeep(frequency = 440, duration = 0.2, type: OscillatorType = 'sine', volume = getAlarmSettings().volume) {
    try {
        const AudioContextConstructor = window.AudioContext || (window as any).webkitAudioContext;
        if (!AudioContextConstructor) return;

        audioContext ??= new AudioContextConstructor();
        const audioCtx = audioContext;
        if (audioCtx.state === 'suspended') {
            void audioCtx.resume();
        }

        const oscillator = audioCtx.createOscillator();
        const gainNode = audioCtx.createGain();

        oscillator.type = type;
        oscillator.frequency.value = frequency;
        
        // Keep the existing level at 50%, with headroom for louder alarms.
        const gain = Math.max(0.00001, Math.min(100, volume) / 100 * 0.2);
        gainNode.gain.setValueAtTime(gain, audioCtx.currentTime);
        // Smooth exponential decay
        gainNode.gain.exponentialRampToValueAtTime(0.00001, audioCtx.currentTime + duration);

        oscillator.connect(gainNode);
        gainNode.connect(audioCtx.destination);

        oscillator.start();
        oscillator.stop(audioCtx.currentTime + duration);
    } catch (e) {
        console.warn('Failed to play beep sound:', e);
    }
}

export function playAlarmTone(tone: AlarmTone = getAlarmTone()) {
    switch (tone) {
        case 'soft':
            playBeep(660, 0.2, 'sine');
            break;
        case 'urgent':
            playBeep(1047, 0.12, 'square');
            setTimeout(() => playBeep(1047, 0.12, 'square'), 140);
            break;
        case 'low':
            playBeep(440, 0.25, 'triangle');
            break;
        case 'chime':
            playBeep(660, 0.18, 'sine');
            setTimeout(() => playBeep(880, 0.25, 'sine'), 160);
            break;
        case 'classic':
        default:
            playBeep(880, 0.15);
            setTimeout(() => playBeep(880, 0.15), 150);
            break;
    }
}
