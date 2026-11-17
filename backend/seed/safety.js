/**
 * Guard rails for `npm run seed`, which wipes the target database.
 *
 * The seed only runs when the target is clearly disposable:
 *  - never when NODE_ENV=production;
 *  - a local MongoDB (localhost / 127.0.0.1 / ::1 / a docker host), or
 *  - a database whose name says it is disposable (test, dev, demo, seed,
 *    sandbox, local, staging, audit), or
 *  - an explicit `--wipe=<database name>` that repeats the exact database name.
 */

const DISPOSABLE_NAME = /(^|[_-])(test|tests|dev|demo|seed|sandbox|local|staging|audit|e2e)([_-]|$)/i;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0", "mongo", "mongodb", "host.docker.internal"]);

/** Parse host list and database name out of a MongoDB connection string. */
export const describeMongoUri = (uri) => {
  const match = /^mongodb(\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)(?:\/([^?]*))?/.exec(String(uri || ""));
  if (!match) return null;
  const hosts = match[2].split(",").map((h) => h.replace(/:\d+$/, "").toLowerCase());
  return { srv: Boolean(match[1]), hosts, dbName: decodeURIComponent(match[3] || "") };
};

/**
 * Decide whether the seed may wipe the database.
 * Returns { ok, dbName, reason }.
 */
export const checkSeedTarget = ({ uri, dbName: explicitDbName, nodeEnv, argv = [] }) => {
  if (nodeEnv === "production") {
    return { ok: false, reason: "NODE_ENV is production. The seed never runs against production." };
  }
  const info = describeMongoUri(uri);
  if (!info) return { ok: false, reason: "MONGODB_URI is missing or is not a mongodb:// connection string." };

  const dbName = explicitDbName || info.dbName || "test";
  const local = !info.srv && info.hosts.every((h) => LOCAL_HOSTS.has(h));
  const disposableName = DISPOSABLE_NAME.test(dbName);
  const wipeArg = argv.find((a) => a.startsWith("--wipe="));
  const confirmed = wipeArg && wipeArg.slice("--wipe=".length) === dbName;

  if (local || disposableName || confirmed) return { ok: true, dbName };

  return {
    ok: false,
    dbName,
    reason:
      `Refusing to wipe "${dbName}" on ${info.hosts.join(", ")}: it is not a local database and its name ` +
      `does not mark it as disposable. Point MONGODB_URI/DB_NAME at a test database (e.g. stayhaven_dev), ` +
      `or re-run with --wipe=${dbName} if you really mean to erase it.`,
  };
};
