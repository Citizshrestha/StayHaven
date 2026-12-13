import mongoose from "mongoose";
import dns from "dns";
import tls from "node:tls";
import { createLogger } from "../utils/logger.js";

const logger = createLogger('Database');

// UDP DNS can be unavailable on restricted networks. Keep resolver overrides
// opt-in; forcing public UDP resolvers made Atlas unreachable on such hosts.
if (process.env.DNS_SERVERS) {
    dns.setServers(process.env.DNS_SERVERS.split(",").map(value => value.trim()).filter(Boolean));
}

const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";
const DNS_NAME = /^(?=.{1,253}$)[a-z0-9_.-]+$/i;

const queryDnsOverHttps = async (name, type) => {
    if (!DNS_NAME.test(name)) throw new Error("Invalid DNS name");
    const url = new URL(DOH_ENDPOINT);
    url.search = new URLSearchParams({ name, type }).toString();
    const response = await fetch(url, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("DNS-over-HTTPS request failed");
    const payload = await response.json();
    if (payload?.Status !== 0 || !Array.isArray(payload.Answer)) {
        throw new Error("DNS-over-HTTPS lookup failed");
    }
    return payload.Answer;
};

// The DoH fallback builds a standard URI, so the driver's SRV checks won't run.
// Compare whole DNS labels and require a child host for one- or two-label seeds.
const srvHostname = (name) => {
    const host = name?.toLowerCase().replace(/\.$/, "");
    if (!host || !DNS_NAME.test(host) || host.split(".").some(label => !label || label.length > 63)) {
        throw new Error("Invalid MongoDB SRV hostname");
    }
    return host;
};

const resolveSrvUriOverHttps = async (uri) => {
    const parsed = new URL(uri);
    const seed = srvHostname(parsed.hostname);
    const labels = seed.split(".");
    const domain = labels.length < 3 ? seed : labels.slice(1).join(".");
    const records = await queryDnsOverHttps(`_mongodb._tcp.${seed}`, "SRV");
    const hosts = records
        .filter(record => record.type === 33)
        .map(record => {
            const parts = typeof record.data === "string" ? record.data.trim().split(/\s+/) : [];
            const port = Number(parts[2]);
            const host = srvHostname(parts[3]);
            if (parts.length !== 4 || !host.endsWith(`.${domain}`) ||
                !Number.isInteger(port) || port < 1 || port > 65535) {
                throw new Error("Invalid MongoDB SRV record");
            }
            return `${host}:${port}`;
        });
    if (!hosts.length) throw new Error("MongoDB Atlas SRV records were not found");

    const params = new URLSearchParams(parsed.search);
    try {
        const txtRecords = await queryDnsOverHttps(seed, "TXT");
        for (const record of txtRecords.filter(record => record.type === 16 && typeof record.data === "string")) {
            const text = record.data.replace(/^"|"$/g, "").replace(/"\s+"/g, "");
            for (const [key, value] of new URLSearchParams(text)) {
                if (["authSource", "replicaSet", "loadBalanced"].includes(key) && !params.has(key)) params.set(key, value);
            }
        }
    } catch {
        // Atlas TXT options are optional; the SRV hosts remain authoritative.
    }
    params.set("tls", "true");
    const credentials = parsed.username
        ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ""}@`
        : "";
    return `mongodb://${credentials}${hosts.join(",")}${parsed.pathname}?${params.toString()}`;
};

const dohLookup = (hostname, options, callback) => {
    const settings = typeof options === "object" ? options : { family: options };
    const family = Number(settings?.family) || 0;
    const types = family === 6 ? [["AAAA", 28, 6]] : family === 4 ? [["A", 1, 4]] : [["A", 1, 4], ["AAAA", 28, 6]];
    Promise.all(types.map(async ([type, recordType, addressFamily]) =>
        (await queryDnsOverHttps(hostname, type))
            .filter(record => record.type === recordType && typeof record.data === "string")
            .map(record => ({ address: record.data, family: addressFamily }))))
        .then(groups => groups.flat())
        .then(addresses => {
            if (!addresses.length) throw new Error("Host address was not found");
            if (settings?.all) callback(null, addresses);
            else callback(null, addresses[0].address, addresses[0].family);
        })
        .catch(error => callback(error));
};

// Node ships its own CA bundle and, by default, does not include certificates
// trusted through the Windows certificate store. Corporate antivirus/proxies
// can re-sign Atlas TLS traffic with a locally trusted CA, which otherwise
// surfaces as Mongoose's misleading Atlas allowlist error. Merge the Windows
// store into Node's defaults when the runtime supports the system-CA API.
if (
    process.platform === "win32" &&
    typeof tls.getCACertificates === "function" &&
    typeof tls.setDefaultCACertificates === "function"
) {
    const defaultCAs = tls.getCACertificates("default");
    const systemCAs = tls.getCACertificates("system");

    if (systemCAs.length > 0) {
        tls.setDefaultCACertificates([...new Set([...defaultCAs, ...systemCAs])]);
        logger.info("Windows system certificates added to Node.js TLS trust store");
    }
}

/**
 * Whether the connected deployment can run multi-document transactions
 * (a replica set, or a sharded cluster via mongos). Wallet payments, desk
 * payments, check-in and refunds all need them; a standalone server can't.
 */
export const supportsTransactions = async (connection = mongoose.connection) => {
    const hello = await connection.db.admin().command({ hello: 1 });
    return Boolean(hello.setName || hello.msg === "isdbgrid");
};

const connectDB = async () => {
    const isProduction = process.env.NODE_ENV === "production";

    try {
        if (!process.env.MONGODB_URI) {
            logger.error("MONGODB_URI is not defined in the .env file");
            if (isProduction) {
                throw new Error("MONGODB_URI is required in production");
            }

            logger.warn("Starting backend without MongoDB connection (development mode)");
            return false;
        }

        const isSrv = process.env.MONGODB_URI.startsWith("mongodb+srv://");
        const forceDoh = process.env.MONGODB_DOH_FALLBACK === "true" && isSrv;

        try {
            const connectionUri = forceDoh
                ? await resolveSrvUriOverHttps(process.env.MONGODB_URI)
                : process.env.MONGODB_URI;
            await mongoose.connect(connectionUri, {
                serverSelectionTimeoutMS: 10000, // 10 seconds timeout for initial connection
                socketTimeoutMS: 45000, // 45 seconds timeout for socket operations
                ...(forceDoh ? { lookup: dohLookup } : {}),
            });
        } catch (primaryErr) {
            // If standard SRV resolution failed and DoH wasn't already used, try DoH fallback automatically
            if (isSrv && !forceDoh) {
                logger.warn("Primary MongoDB SRV connection failed; retrying via DNS-over-HTTPS fallback", {
                    message: primaryErr?.message,
                });
                const fallbackUri = await resolveSrvUriOverHttps(process.env.MONGODB_URI);
                await mongoose.connect(fallbackUri, {
                    serverSelectionTimeoutMS: 10000,
                    socketTimeoutMS: 45000,
                    lookup: dohLookup,
                });
            } else {
                throw primaryErr;
            }
        }

        // Set default query timeout for all queries
        mongoose.set('maxTimeMS', 10000); // 10 seconds for all queries

        logger.info("MongoDB Connected Successfully");

        if (!(await supportsTransactions())) {
            const message = "MongoDB is a standalone server, so payments, check-in and refunds can't use transactions. "
                + "Use a replica set: Atlas, the bundled Docker MongoDB (?replicaSet=rs0), or start mongod with --replSet.";
            if (isProduction) {
                await mongoose.disconnect();
                throw new Error(message);
            }
            logger.error(message);
        }

        // Demo data is never written on boot. Use `npm run seed` against a
        // disposable database instead (see backend/seed/).

        return true;
    } catch (error) {
        logger.error("MongoDB Connection Failed", {
            message: error.message,
            hint: isProduction
                ? "Verify MONGODB_URI and ensure MongoDB Atlas Network Access allows Render's outbound IPs (or 0.0.0.0/0)."
                : undefined,
        });

        // Do not crash the HTTP server process on transient Atlas/network errors;
        // server.js binds the port for Render health checks and retries connecting in the background.
        logger.warn("Continuing startup without initial MongoDB connection; background reconnect will retry");
        return false;
    }
};

export default connectDB;
