import { describe, it, expect, beforeEach, vi } from 'vitest';
import { isHttpError } from '@sveltejs/kit';

const getStatus = vi.fn();
const checkTarget = vi.fn();
vi.mock('#lib/server/whatsapp.js', () => ({
    getWhatsApp: () => ({ getStatus, checkTarget })
}));

const { GET } = await import('../../../../src/routes/api/whatsapp/status/+server.js');
const { POST } = await import('../../../../src/routes/api/whatsapp/validate-group/+server.js');

const BASE = 'http://pirates.leagr.co.za/api/whatsapp';

/** @param {boolean} isAdmin */
const locals = (isAdmin) => ({ leagueId: 'pirates', isAdmin });

/**
 * @param {unknown} body
 * @param {boolean} [isAdmin]
 */
function validate(body, isAdmin = true) {
    return POST({
        request: new Request(`${BASE}/validate-group`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: typeof body === 'string' ? body : JSON.stringify(body)
        }),
        locals: locals(isAdmin)
    });
}

/** @param {number} status */
const httpError = (status) => (/** @type {unknown} */ e) => isHttpError(e) && e.status === status;

describe('GET /api/whatsapp/status', () => {
    beforeEach(() => vi.clearAllMocks());

    it('returns the connection status to admins', async () => {
        getStatus.mockReturnValue({ status: 'connected', account: '27820000000' });
        const response = await GET({ locals: locals(true) });
        await expect(response.json()).resolves.toEqual({
            status: 'connected',
            account: '27820000000'
        });
    });

    it('refuses non-admins', async () => {
        await expect(GET({ locals: locals(false) })).rejects.toSatisfy(httpError(403));
        expect(getStatus).not.toHaveBeenCalled();
    });
});

describe('POST /api/whatsapp/validate-group', () => {
    beforeEach(() => vi.clearAllMocks());

    it('checks the trimmed group name', async () => {
        checkTarget.mockResolvedValue('valid');
        const response = await validate({ groupName: '  Saturday 5s ⚽ ' });
        expect(checkTarget).toHaveBeenCalledWith('Saturday 5s ⚽');
        await expect(response.json()).resolves.toEqual({ result: 'valid' });
    });

    it.each(['not-found', 'ambiguous', 'not-connected', 'disabled'])(
        'passes on %s',
        async (result) => {
            checkTarget.mockResolvedValue(result);
            await expect((await validate({ groupName: 'x' })).json()).resolves.toEqual({
                result
            });
        }
    );

    it('refuses non-admins', async () => {
        await expect(validate({ groupName: 'x' }, false)).rejects.toSatisfy(httpError(403));
        expect(checkTarget).not.toHaveBeenCalled();
    });

    it.each([
        ['a missing name', {}],
        ['a blank name', { groupName: '   ' }],
        ['a non-string name', { groupName: 42 }],
        ['an over-long name', { groupName: 'x'.repeat(101) }],
        ['invalid JSON', '{nope']
    ])('rejects %s', async (_label, body) => {
        await expect(validate(body)).rejects.toSatisfy(httpError(400));
        expect(checkTarget).not.toHaveBeenCalled();
    });
});
