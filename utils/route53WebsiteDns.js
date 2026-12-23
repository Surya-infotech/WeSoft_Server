"use strict";

const { Route53Client, ChangeResourceRecordSetsCommand } = require("@aws-sdk/client-route-53");

let route53Singleton;

function isWebsiteRoute53DnsEnabled() {
    return !!(
        process.env.WEBSITE_HOSTED_ZONE_ID &&
        process.env.WEBSITE_DOMAIN_NAME &&
        process.env.WEBSITE_FRONTEND_CLOUDFRONT_URL &&
        process.env.AWS_ACCESS_KEY_ID &&
        process.env.AWS_SECRET_ACCESS_KEY &&
        process.env.AWS_REGION
    );
}

function getRoute53Client() {
    if (!route53Singleton) {
        route53Singleton = new Route53Client({
            region: process.env.AWS_REGION,
            credentials: {
                accessKeyId: process.env.AWS_ACCESS_KEY_ID,
                secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
            },
        });
    }
    return route53Singleton;
}

/** Fully-qualified record name ending with a dot (Route53 style). */
function fqdnForWebsiteHostLabel(hostLabel) {
    const domain = (process.env.WEBSITE_DOMAIN_NAME || "").replace(/\.$/, "");
    const label = String(hostLabel || "").trim().replace(/\.$/, "").toLowerCase();
    return `${label}.${domain}.`;
}

function websiteCnameRecord(hostLabel) {
    const name = fqdnForWebsiteHostLabel(hostLabel);
    return {
        Name: name,
        Type: "CNAME",
        TTL: 300,
        ResourceRecords: [{ Value: process.env.WEBSITE_FRONTEND_CLOUDFRONT_URL }],
    };
}

/**
 * Create or update CNAME: `{hostLabel}.{WEBSITE_DOMAIN_NAME}` → WEBSITE_FRONTEND_CLOUDFRONT_URL
 * Uses Action: "UPSERT" so it safely creates or updates without throwing duplicate errors.
 */
async function createWebsiteFrontendCname(hostLabel, options = {}) {
    if (!isWebsiteRoute53DnsEnabled()) {
        if (!options.silent) console.warn("[route53] skipped website create — set WEBSITE_HOSTED_ZONE_ID, WEBSITE_DOMAIN_NAME, WEBSITE_FRONTEND_CLOUDFRONT_URL, AWS_*");
        return null;
    }
    const client = getRoute53Client();
    const record = websiteCnameRecord(hostLabel);
    await client.send(
        new ChangeResourceRecordSetsCommand({
            HostedZoneId: process.env.WEBSITE_HOSTED_ZONE_ID,
            ChangeBatch: {
                Comment: `Website frontend CNAME: ${record.Name}`,
                Changes: [{ Action: "UPSERT", ResourceRecordSet: record }],
            },
        })
    );
    if (!options.silent) {
        console.log(`[route53] UPSERT website ${record.Name} → ${process.env.WEBSITE_FRONTEND_CLOUDFRONT_URL}`);
    }
    return record;
}

/**
 * Delete CNAME: `{hostLabel}.{WEBSITE_DOMAIN_NAME}` → WEBSITE_FRONTEND_CLOUDFRONT_URL
 */
async function deleteWebsiteFrontendCname(hostLabel, options = {}) {
    if (!isWebsiteRoute53DnsEnabled()) {
        if (!options.silent) console.warn("[route53] skipped website delete — set WEBSITE_HOSTED_ZONE_ID, WEBSITE_DOMAIN_NAME, WEBSITE_FRONTEND_CLOUDFRONT_URL, AWS_*");
        return null;
    }
    const client = getRoute53Client();
    const record = websiteCnameRecord(hostLabel);
    try {
        await client.send(
            new ChangeResourceRecordSetsCommand({
                HostedZoneId: process.env.WEBSITE_HOSTED_ZONE_ID,
                ChangeBatch: {
                    Comment: `Delete website frontend CNAME: ${record.Name}`,
                    Changes: [{ Action: "DELETE", ResourceRecordSet: record }],
                },
            })
        );
        if (!options.silent) {
            console.log(`[route53] DELETE website ${record.Name}`);
        }
        return record;
    } catch (err) {
        if (err.name === "InvalidChangeBatch" && err.message?.includes("not found")) {
            return null;
        }
        console.warn(`[route53] warning deleting website ${record.Name}:`, err.message || err);
        return null;
    }
}

module.exports = {
    createWebsiteFrontendCname,
    deleteWebsiteFrontendCname,
    isWebsiteRoute53DnsEnabled,
};