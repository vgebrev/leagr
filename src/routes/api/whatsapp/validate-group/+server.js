import { error, json } from '@sveltejs/kit';
import { getWhatsApp } from '#lib/server/whatsapp.js';
import { parseRequestBody } from '#lib/shared/validation.js';

/** WhatsApp caps group names at 100 characters. */
const MAX_GROUP_NAME_LENGTH = 100;

/**
 * Admin-only: check a WhatsApp group name against the groups the paired number is in.
 * Expects { groupName }; returns { result: 'valid' | 'not-found' | 'ambiguous' |
 * 'not-connected' | 'disabled' }.
 */
export const POST = async ({ request, locals }) => {
    if (!locals.isAdmin) {
        return error(403, 'Admin privileges required.');
    }

    const body = await parseRequestBody(request);
    if (!body.isValid) {
        return error(400, body.error);
    }

    const groupName = body.data?.groupName;
    if (typeof groupName !== 'string' || !groupName.trim()) {
        return error(400, 'groupName is required');
    }
    const trimmed = groupName.trim();
    if (trimmed.length > MAX_GROUP_NAME_LENGTH) {
        return error(400, `groupName cannot exceed ${MAX_GROUP_NAME_LENGTH} characters`);
    }

    return json({ result: await getWhatsApp().checkTarget(trimmed) });
};
