import { describe, it, expect } from 'vitest';
import {
    getEffectiveWhatsAppSettings,
    defaultWhatsAppSettings,
    LEAGUE_ONLY_SETTINGS
} from '#lib/shared/defaults.js';

describe('getEffectiveWhatsAppSettings', () => {
    it('is the defaults (off, no group, every notification on) for a league without a block', () => {
        expect(getEffectiveWhatsAppSettings({})).toEqual({
            enabled: false,
            groupName: '',
            notifications: { registrationOpen: true, drawReplay: true, playerRemoved: true }
        });
        expect(getEffectiveWhatsAppSettings(null)).toEqual(defaultWhatsAppSettings);
    });

    // The league settings merge is shallow: a partial block must not lose nested defaults.
    it('deep-merges a partial block over the defaults', () => {
        const effective = getEffectiveWhatsAppSettings({
            whatsapp: /** @type {any} */ ({
                enabled: true,
                groupName: 'Saturday 5s',
                notifications: { playerRemoved: false }
            })
        });
        expect(effective).toEqual({
            enabled: true,
            groupName: 'Saturday 5s',
            notifications: { registrationOpen: true, drawReplay: true, playerRemoved: false }
        });
    });

    it('does not share nested objects with the defaults', () => {
        const effective = getEffectiveWhatsAppSettings({});
        effective.notifications.registrationOpen = false;
        expect(defaultWhatsAppSettings.notifications.registrationOpen).toBe(true);
    });

    it('is stored at league level', () => {
        expect(LEAGUE_ONLY_SETTINGS).toContain('whatsapp');
    });
});
