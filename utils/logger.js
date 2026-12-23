"use strict";

const LEVELS = {
    error: 0,
    warn: 1,
    info: 2,
    debug: 3,
};

const getActiveLevel = () => {
    const raw = String(process.env.LOG_LEVEL || "").trim().toLowerCase();
    if (raw && LEVELS[raw] !== undefined) return LEVELS[raw];
    return process.env.NODE_ENV === "production" ? LEVELS.warn : LEVELS.info;
};

const formatPrefix = (level, scope) => {
    const ts = new Date().toISOString();
    return scope ? `[${ts}] [${level.toUpperCase()}] [${scope}]` : `[${ts}] [${level.toUpperCase()}]`;
};

const createLogger = (scope = "") => ({
    error: (...args) => {
        if (getActiveLevel() >= LEVELS.error) {
            console.error(formatPrefix("error", scope), ...args);
        }
    },
    warn: (...args) => {
        if (getActiveLevel() >= LEVELS.warn) {
            console.warn(formatPrefix("warn", scope), ...args);
        }
    },
    info: (...args) => {
        if (getActiveLevel() >= LEVELS.info) {
            console.log(formatPrefix("info", scope), ...args);
        }
    },
    debug: (...args) => {
        if (getActiveLevel() >= LEVELS.debug) {
            console.log(formatPrefix("debug", scope), ...args);
        }
    },
});

module.exports = {
    createLogger,
    logger: createLogger("App"),
};
