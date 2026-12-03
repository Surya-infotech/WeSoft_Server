"use strict";

const { Route53Client, ChangeResourceRecordSetsCommand } = require("@aws-sdk/client-route-53");

let route53Singleton;

function isRoute53DnsEnabled() {
    return !!(
        process.env.HOSTED_ZONE_ID &&
        process.env.DOMAIN_NAME &&
        process.env.FRONTEND_CLOUDFRONT_URL &&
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
function fqdnForHostLabel(hostLabel) {
    const domain = (process.env.DOMAIN_NAME || "").replace(/\.$/, "");
    const label = String(hostLabel || "").trim().replace(/\.$/, "").toLowerCase();
    return `${label}.${domain}.`;
}

function cnameRecord(hostLabel) {
    const name = fqdnForHostLabel(hostLabel);
    return {
        Name: name,
        Type: "CNAME",
        TTL: 300,
        ResourceRecords: [{ Value: process.env.FRONTEND_CLOUDFRONT_URL }],
    };
}

/**
 * Create or update CNAME: `{hostLabel}.{DOMAIN_NAME}` → FRONTEND_CLOUDFRONT_URL
 * Uses Action: "UPSERT" so it safely creates or updates without throwing duplicate errors.
 */
async function createTenantFrontendCname(hostLabel, options = {}) {
    if (!isRoute53DnsEnabled()) {
        if (!options.silent) console.warn("[route53] skipped create — set HOSTED_ZONE_ID, DOMAIN_NAME, FRONTEND_CLOUDFRONT_URL, AWS_*");
        return null;
    }
    const client = getRoute53Client();
    const record = cnameRecord(hostLabel);
    await client.send(
        new ChangeResourceRecordSetsCommand({
            HostedZoneId: process.env.HOSTED_ZONE_ID,
            ChangeBatch: {
                Comment: `Tenant frontend CNAME: ${record.Name}`,
                Changes: [{ Action: "UPSERT", ResourceRecordSet: record }],
            },
        })
    );
    if (!options.silent) {
        console.log(`[route53] UPSERT ${record.Name} → ${process.env.FRONTEND_CLOUDFRONT_URL}`);
    }
    return record;
}

/**
 * Delete CNAME: `{hostLabel}.{DOMAIN_NAME}` → FRONTEND_CLOUDFRONT_URL
 */
async function deleteTenantFrontendCname(hostLabel, options = {}) {
    if (!isRoute53DnsEnabled()) {
        if (!options.silent) console.warn("[route53] skipped delete — set HOSTED_ZONE_ID, DOMAIN_NAME, FRONTEND_CLOUDFRONT_URL, AWS_*");
        return null;
    }
    const client = getRoute53Client();
    const record = cnameRecord(hostLabel);
    try {
        await client.send(
            new ChangeResourceRecordSetsCommand({
                HostedZoneId: process.env.HOSTED_ZONE_ID,
                ChangeBatch: {
                    Comment: `Delete tenant frontend CNAME: ${record.Name}`,
                    Changes: [{ Action: "DELETE", ResourceRecordSet: record }],
                },
            })
        );
        if (!options.silent) {
            console.log(`[route53] DELETE ${record.Name}`);
        }
        return record;
    } catch (err) {
        if (err.name === "InvalidChangeBatch" && err.message?.includes("not found")) {
            return null;
        }
        console.warn(`[route53] warning deleting ${record.Name}:`, err.message || err);
        return null;
    }
}

module.exports = {
    createTenantFrontendCname,
    deleteTenantFrontendCname,
    isRoute53DnsEnabled,
};