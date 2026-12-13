import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

test('critical audit events', { timeout: 180000 }, async (t) => {
  await withEphemeralWalletDatabase(async ({ reconnect }) => {
    const { AuditLog, PendingAudit } = await import('../models/auditLog.model.js');
    const { PlatformSettings } = await import('../models/platformSettings.model.js');
    const { auditMiddleware, logAudit, retryPendingAudits } = await import('../middleware/auditLogger.js');
    const { updatePlatformSettings, toggleMaintenanceMode } = await import('../controllers/systemConfig.controller.js');
    await Promise.all([AuditLog.init(), PendingAudit.init(), PlatformSettings.init()]);
    const id = new mongoose.Types.ObjectId();
    const req = { user: { _id: id, email: 'private@example.invalid' }, get: () => 'private-agent' };
    const alerts = [];
    t.mock.method(console, 'error', (...args) => alerts.push(args.join(' ')));
    const fail = async () => { throw new Error('private-driver-message'); };
    const write = () => logAudit(id, 'order_payment_confirmed', 'order', id, null,
      { amount: 800, method: 'cash', reference: 'private-reference', notes: 'private-text' }, req);

    await t.test('settings and maintenance roll back if their audit write fails', async (st) => {
      await PlatformSettings.create({ _id: 'singleton', bookingTaxRate: 13, maintenanceMode: false,
        membershipBankAccount: { accountNumber: 'private-number' } });
      const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
      const mock = st.mock.method(AuditLog.prototype, 'save', fail);
      await updatePlatformSettings({ ...req, body: { bookingTaxRate: 10 } }, res);
      assert.equal(res.code, 500);
      await toggleMaintenanceMode({ ...req, body: { enabled: true } }, res);
      assert.equal(res.code, 500);
      assert.doesNotMatch(JSON.stringify(res.body), /private-/);
      const settings = await PlatformSettings.findById('singleton');
      assert.equal(settings.bookingTaxRate, 13);
      assert.equal(settings.maintenanceMode, false);
      assert.equal(await PendingAudit.countDocuments(), 0);
      assert.ok(alerts.some(line => line.includes('Aborting change')));
      mock.mock.restore();
      await updatePlatformSettings({ ...req, body: { bookingTaxRate: 10 } }, res);
      assert.equal(res.body.success, true);
      const event = await AuditLog.findOne({ action: 'update_platform_settings' }).lean();
      assert.equal(event.before.bookingTaxRate, 13);
      assert.equal(event.after.bookingTaxRate, 10);
      assert.doesNotMatch(JSON.stringify(event), /private|membershipBankAccount|adminEmail|userAgent/);
    });

    await t.test('committed payment audit survives a reconnect and retry without duplicates', async (st) => {
      st.mock.method(AuditLog.prototype, 'save', fail, { times: 1 });
      await write();
      await reconnect();
      const queued = await PendingAudit.findOne().lean();
      assert.ok(queued);
      assert.ok(alerts.some(line => line.includes('queued for retry') && line.includes(String(queued._id))));
      assert.deepEqual(queued.after, { amount: 800, method: 'cash' });
      assert.doesNotMatch(JSON.stringify(queued), /private/);
      st.mock.method(PendingAudit, 'deleteOne', fail, { times: 1 });
      await retryPendingAudits();
      assert.ok(await PendingAudit.exists({ _id: queued._id }));
      await Promise.all([retryPendingAudits(), retryPendingAudits()]);
      assert.equal(await PendingAudit.countDocuments(), 0);
      const events = await AuditLog.find({ action: 'order_payment_confirmed' }).lean();
      assert.equal(events.length, 1);
      assert.ok(events[0]._id.equals(queued._id));
      assert.deepEqual(events[0].createdAt, queued.createdAt);
    });

    await t.test('a second storage failure alerts operators without requesting another payment', async (st) => {
      st.mock.method(AuditLog.prototype, 'save', fail);
      st.mock.method(PendingAudit, 'create', fail);
      await write();
      assert.match(alerts.at(-1), /Reconcile this action manually/);
      assert.match(alerts.at(-1), /order_payment_confirmed/);
      assert.doesNotMatch(alerts.join(' '), /private|example\.invalid/);
    });

    await t.test('unauthenticated staff events keep target IDs separate from actors', async () => {
      const request = {};
      auditMiddleware(request, {}, () => {});
      const { staffLogin } = await import('../controllers/staffController.js');
      request.body = { email: 'private@example.invalid', password: 'private-test' };
      const status = await new Promise((resolve, reject) => staffLogin(request, {
        status(code) { this.code = code; return this; },
        json() { resolve(this.code); },
      }, reject));
      assert.equal(status, 401);
      await request.audit.accountLocked(id);
      await request.audit.passwordResetRequested(id);
      const records = await AuditLog.find({ resource: 'staff_auth' }).lean();
      assert.equal(records.length, 3);
      assert.ok(records.every(entry => entry.admin === null));
      assert.doesNotMatch(JSON.stringify(records), /private|example\.invalid/);
      assert.ok(records.find(entry => entry.action === 'staff_account_locked').resourceId.equals(id));
      await assert.rejects(AuditLog.create({ action: 'update_user', resource: 'user' }), /admin/);
    });
  });
});
