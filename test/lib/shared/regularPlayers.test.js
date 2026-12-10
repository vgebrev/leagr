import { describe, it, expect } from 'vitest';
import { isRegularPlayer, regularsReferenceDate } from '#lib/shared/regularPlayers.js';

describe('regularPlayers', () => {
    it('judges a past year at 31 December and the current year at today', () => {
        const now = new Date(2026, 11, 6);
        expect(regularsReferenceDate(2025, now)).toEqual(new Date(2025, 11, 31));
        expect(regularsReferenceDate(2026, now)).toBe(now);
    });

    it('needs 2+ appearances and a last appearance within 2 months', () => {
        const ref = new Date(2026, 11, 6);
        expect(isRegularPlayer('2026-11-28', 5, ref)).toBe(true);
        expect(isRegularPlayer('2026-10-06', 2, ref)).toBe(true);
        expect(isRegularPlayer('2026-09-26', 5, ref)).toBe(false);
        expect(isRegularPlayer('2026-11-28', 1, ref)).toBe(false);
        expect(isRegularPlayer(null, 5, ref)).toBe(false);
    });
});
