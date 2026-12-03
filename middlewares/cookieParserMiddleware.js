/**
 * Lightweight cookie parser middleware for Express.
 * Parses the incoming HTTP 'Cookie' header into req.cookies object.
 */
const cookieParserMiddleware = (req, res, next) => {
    req.cookies = {};
    const cookieHeader = req.headers?.cookie;

    if (cookieHeader && typeof cookieHeader === "string") {
        const pairs = cookieHeader.split(";");
        for (let i = 0; i < pairs.length; i++) {
            const pair = pairs[i];
            const eqIdx = pair.indexOf("=");
            if (eqIdx !== -1) {
                const key = pair.substring(0, eqIdx).trim();
                const val = pair.substring(eqIdx + 1).trim();
                try {
                    req.cookies[key] = decodeURIComponent(val);
                } catch {
                    req.cookies[key] = val;
                }
            }
        }
    }
    next();
};

module.exports = cookieParserMiddleware;
