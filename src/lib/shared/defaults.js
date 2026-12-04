/**
 * Centralised default values for the application
 */

/**
 * Settings that can be overridden at the day level
 */
/** @type {(keyof DaySettings)[]} */
export const DAY_LEVEL_SETTINGS = ['playerLimit'];

/**
 * Settings that are only stored at the league level
 */
export const LEAGUE_ONLY_SETTINGS = [
    'competitionDays',
    'registrationWindow',
    'teamGeneration',
    'canRegenerateTeams',
    'canResetSchedule',
    'seedTeams',
    'teamDrawRequiresAdmin',
    'discipline',
    'teamLogos',
    'momentum',
    'gameDurationMinutes',
    'lastPlayEnabled',
    'lastPlaySeconds',
    // WhatsApp group notifications. Like fantasy, absent from `defaultSettings`; resolved by
    // getEffectiveWhatsAppSettings().
    'whatsapp',
    // Weekly fantasy overrides. Deliberately absent from `defaultSettings`: the top-level
    // merge is shallow, and resolveFantasyConfig() already deep-merges every nested default.
    'fantasy'
];

/**
 * Default league settings
 * @type {LeagueSettings}
 */
export const defaultSettings = {
    competitionDays: [6], // Array of weekdays (0=Sunday, 6=Saturday)
    registrationWindow: {
        enabled: true,
        startDayOffset: -2, // Days before competition day
        startTime: '07:30', // Time on start day
        teamDrawDayOffset: -1, // Days before competition day
        teamDrawTime: '16:00', // Time on team draw day
        endDayOffset: 0, // Days relative to competition day
        endTime: '12:00' // Time on end day
    },
    teamGeneration: {
        minTeams: 2,
        maxTeams: 5,
        minPlayersPerTeam: 5,
        maxPlayersPerTeam: 7
    },
    playerLimit: 24,
    // Match Centre game timer. Flat keys rather than a nested block: the league
    // settings merge is shallow, so a nested object would drop its own defaults
    // on a partial write (see getEffectiveMomentumSettings for that workaround).
    gameDurationMinutes: 8,
    // "Last play": after regulation time the team in possession gets one final
    // chance. Off by default — it's a per-league rule, not a general convention.
    lastPlayEnabled: false,
    lastPlaySeconds: 60,
    canRegenerateTeams: false,
    canResetSchedule: false,
    seedTeams: true,
    teamDrawRequiresAdmin: false,
    discipline: {
        enabled: true,
        noShowThreshold: 2
    },
    teamLogos: {
        enabled: false
    },
    momentum: {
        enabled: true,
        // Half-lives in weeks; coolHalfLifeWeeks decays the signal on calendar time
        // between a player's last session and now. minSessions damps cold-start swings.
        ballers: {
            fastHalfLifeWeeks: 2,
            slowHalfLifeWeeks: 10,
            coolHalfLifeWeeks: 2,
            minSessions: 5
        },
        // Champions uses a slower fast EMA: placement reflects the team draw, so a
        // single lucky draw shouldn't spike a player to max heat.
        champions: {
            fastHalfLifeWeeks: 3,
            slowHalfLifeWeeks: 10,
            coolHalfLifeWeeks: 3,
            minSessions: 5
        }
    }
};

export const defaultPlayers = {
    available: [],
    waitingList: []
};

/**
 * Get effective league settings by merging with defaults
 * @param {LeagueInfo | null | undefined} leagueInfo - League info object from server
 * @returns {LeagueSettings} - Merged league settings
 */
export function getEffectiveLeagueSettings(leagueInfo) {
    if (!leagueInfo) return defaultSettings;

    return {
        ...defaultSettings,
        ...leagueInfo.settings
    };
}

/**
 * Get effective momentum settings by deep-merging league overrides over defaults
 * (the top-level settings merge is shallow, so a partial momentum object would
 * otherwise lose nested defaults).
 * @param {Partial<LeagueSettings>|null|undefined} leagueSettings - Effective league settings
 * @returns {MomentumSettings}
 */
export function getEffectiveMomentumSettings(leagueSettings) {
    const defaults = /** @type {MomentumSettings} */ (defaultSettings.momentum);
    const overrides = leagueSettings?.momentum;
    return {
        enabled: overrides?.enabled ?? defaults.enabled,
        ballers: { ...defaults.ballers, ...overrides?.ballers },
        champions: { ...defaults.champions, ...overrides?.champions }
    };
}

/** @type {WhatsAppSettings} */
export const defaultWhatsAppSettings = {
    enabled: false,
    groupName: '',
    notifications: {
        registrationOpen: true,
        drawReplay: true,
        playerRemoved: true
    }
};

/**
 * Effective WhatsApp settings: league overrides deep-merged over defaults (the top-level
 * settings merge is shallow, so a partial block would otherwise lose nested defaults).
 * @param {Partial<LeagueSettings> | null | undefined} leagueSettings
 * @returns {WhatsAppSettings}
 */
export function getEffectiveWhatsAppSettings(leagueSettings) {
    const overrides = leagueSettings?.whatsapp;
    return {
        enabled: overrides?.enabled ?? defaultWhatsAppSettings.enabled,
        groupName: overrides?.groupName ?? defaultWhatsAppSettings.groupName,
        notifications: {
            ...defaultWhatsAppSettings.notifications,
            ...overrides?.notifications
        }
    };
}

/**
 * Extract day-level settings defaults from league settings
 * @param {LeagueSettings} leagueSettings - League settings object
 * @returns {DaySettings} - Day-level settings with league defaults
 */
export function getDaySettingsDefaults(leagueSettings) {
    /** @type {DaySettings} */
    const dayDefaults = {
        playerLimit: leagueSettings.playerLimit
    };

    for (const settingKey of DAY_LEVEL_SETTINGS) {
        dayDefaults[settingKey] = leagueSettings[settingKey];
    }

    return dayDefaults;
}
