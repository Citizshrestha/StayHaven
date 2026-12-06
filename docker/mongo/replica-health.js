// Docker healthcheck for the bundled MongoDB (run by mongosh as the root user).
// First run: initiates the single-node replica set. Healthy only once this
// node is a writable primary, so the API never starts against a database
// that can't run transactions.
const setName = process.env.MONGO_REPLICA_SET || 'rs0';
const host = process.env.MONGO_REPLICA_HOST || 'mongodb:27017';
try {
  rs.status();
} catch (err) {
  const notStarted = err.codeName === 'NotYetInitialized' || /no replset config/i.test(String(err.message));
  if (!notStarted) throw err;
  rs.initiate({ _id: setName, members: [{ _id: 0, host }] });
}
if (!db.hello().isWritablePrimary) quit(1);
