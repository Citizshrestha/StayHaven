import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Contact us / Feedback forms: saved in one inbox the superadmin reads, and the
// Contact us messages are e-mailed to the address on the Contact page.
const startFakeBrevo = async () => {
  const seen = [];
  let refuse = false;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      seen.push(JSON.parse(raw || '{}'));
      server.emit('mailReceived');
      if (refuse) { res.statusCode = 400; return res.end(JSON.stringify({ message: 'Sender is not valid' })); }
      return res.end(JSON.stringify({ messageId: '<m@brevo.test>' }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const waitForMail = async () => {
    if (!seen.length) await once(server, 'mailReceived', { signal: AbortSignal.timeout(5000) });
  };
  return { server, seen, waitForMail, setRefuse: (v) => { refuse = v; }, url: `http://127.0.0.1:${server.address().port}/v3` };
};
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));

test('contact messages: inbox for the superadmin and e-mail to support', { timeout: 600000 }, async t => {
  const fake = await startFakeBrevo();
  const saved = { key: process.env.BREVO_API_KEY, url: process.env.BREVO_API_URL, support: process.env.SUPPORT_EMAIL, sender: process.env.SENDER_EMAIL };
  process.env.BREVO_API_URL = fake.url;
  process.env.BREVO_API_KEY = 'good-key';
  process.env.SENDER_EMAIL = 'StayHaven <noreply@stayhaven.test>';
  delete process.env.SUPPORT_EMAIL;
  try {
    await withEphemeralWalletDatabase(async db => {
      const { FooterContent } = await import('../models/FooterContent.model.js');
      const feedback = await import('../controllers/feedbackController.js');
      const Feedback = (await import('../models/feedback.schema.js')).default;
      await Promise.all(Object.values(mongoose.models).map(model => model.init()));

      const call = (handler, req = {}) => new Promise((resolve, reject) => {
        const res = {
          statusCode: 200,
          set() { return this; },
          status(code) { this.statusCode = code; return this; },
          json(body) { resolve({ status: this.statusCode, body }); return this; },
        };
        Promise.resolve(handler({ params: {}, query: {}, body: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, err => {
          if (err) resolve({ status: err.statusCode || err.status || 500, body: { success: false, message: err.message } });
          else reject(new Error('next() called without error'));
        })).catch(reject);
      });
      const contactBody = (over = {}) => ({
        source: 'contact', fullName: 'Sita Gurung', email: 'sita@guest.test', phoneNo: '9800000011',
        subject: 'Booking help', feedback: 'My <b>booking</b> is missing.\nPlease call me.', ...over,
      });
      const scenario = (name, run) => t.test(name, async () => { await db.reset(); fake.seen.length = 0; fake.setRefuse(false); await run(); });
      const setFooterEmail = (email) => FooterContent.create({ contactInfo: { email }, status: 'published', isActive: true });

      await scenario('a contact message is saved with its subject and source', async () => {
        const res = await call(feedback.submitFeedback, { body: contactBody() });
        assert.equal(res.status, 201);
        const doc = await Feedback.findOne().lean();
        assert.equal(doc.source, 'contact');
        assert.equal(doc.subject, 'Booking help');
        assert.equal(doc.status, 'pending');
        // anything that is not "contact" is plain feedback, and the old form still works
        await call(feedback.submitFeedback, { body: { fullName: 'Ram', phoneNo: '9800000012', feedback: 'Nice site', source: 'sms' } });
        assert.equal((await Feedback.findOne({ fullName: 'Ram' }).lean()).source, 'feedback');
        // limits
        const long = await call(feedback.submitFeedback, { body: contactBody({ subject: 'x'.repeat(151) }) });
        assert.equal(long.status, 400);
      });

      await scenario('the message is e-mailed to the address on the Contact page, with a safe reply-to', async () => {
        await setFooterEmail('help@stayhaven.com.np');
        const res = await call(feedback.submitFeedback, { body: contactBody({ subject: 'Hi\r\nBcc: evil@x.test' }) });
        assert.equal(res.status, 201);
        await fake.waitForMail();
        assert.equal(fake.seen.length, 1);
        const mail = fake.seen[0];
        assert.deepEqual(mail.to, [{ email: 'help@stayhaven.com.np' }]);
        assert.deepEqual(mail.replyTo, { email: 'sita@guest.test' }, 'support can answer straight from the mailbox');
        assert.ok(!/[\r\n]/.test(mail.subject), 'no header injection through the subject');
        assert.match(mail.htmlContent, /&lt;b&gt;booking&lt;\/b&gt;/, 'visitor text is escaped');
        assert.ok(!mail.htmlContent.includes('<b>booking</b>'));
      });

      await scenario('no e-mail goes to a placeholder address, but the inbox still has the message', async () => {
        await setFooterEmail('support@example.com');
        const res = await call(feedback.submitFeedback, { body: contactBody() });
        assert.equal(res.status, 201);
        await settle();
        assert.equal(fake.seen.length, 0, 'nothing is sent to example.com');
        assert.equal(await Feedback.countDocuments(), 1);
        // SUPPORT_EMAIL is the fallback when the Contact page has none
        process.env.SUPPORT_EMAIL = 'owner@stayhaven.com.np';
        await call(feedback.submitFeedback, { body: contactBody() });
        await fake.waitForMail();
        assert.deepEqual(fake.seen[0].to, [{ email: 'owner@stayhaven.com.np' }]);
        delete process.env.SUPPORT_EMAIL;
      });

      await scenario('feedback is not e-mailed, and a mail failure never fails the form', async () => {
        await setFooterEmail('help@stayhaven.com.np');
        await call(feedback.submitFeedback, { body: { fullName: 'Ram', phoneNo: '9800000012', feedback: 'Nice site' } });
        await settle();
        assert.equal(fake.seen.length, 0);
        fake.setRefuse(true);
        const res = await call(feedback.submitFeedback, { body: contactBody() });
        assert.equal(res.status, 201, 'the visitor still sees success');
        await fake.waitForMail();
        assert.equal(await Feedback.countDocuments({ source: 'contact' }), 1);
      });

      await scenario('every active superadmin gets a bell notification that links to Messages', async () => {
        const { Role } = await import('../models/role.schema.js');
        const { User } = await import('../models/user.schema.js');
        const { Notification } = await import('../models/notification.schema.js');
        const role = await Role.create({ name: 'superadmin' });
        const a = await User.create({ fullname: 'Super A', username: 'supa', email: 'a@sa.test', password: 'isolated-tests-only', role: role._id });
        await User.create({ fullname: 'Super B', username: 'supb', email: 'b@sa.test', password: 'isolated-tests-only', role: role._id, isActive: false });
        await User.create({ fullname: 'Guest', username: 'guest', email: 'g@sa.test', password: 'isolated-tests-only' });

        await call(feedback.submitFeedback, { body: contactBody({ subject: '<img src=x onerror=alert(1)>' }) });
        await settle(400);
        const notes = await Notification.find().lean();
        assert.equal(notes.length, 1, 'only the active superadmin');
        assert.equal(String(notes[0].user), String(a._id));
        assert.equal(notes[0].type, 'message');
        assert.equal(notes[0].actionUrl, '/messages');
        assert.equal(notes[0].title, 'New Contact us message');
        assert.match(notes[0].message, /^Sita Gurung: /);

        // the honeypot sends no notification either
        await call(feedback.submitFeedback, { body: contactBody({ website: 'spam' }) });
        await settle(300);
        assert.equal(await Notification.countDocuments(), 1);
      });

      await scenario('bad input is refused: blank fields, bad email or phone, missing contact email', async () => {
        const bad = (over) => call(feedback.submitFeedback, { body: contactBody(over) });
        assert.equal((await bad({ fullName: '   ' })).status, 400, 'whitespace-only name');
        assert.equal((await bad({ feedback: '\n\t ' })).status, 400, 'whitespace-only message');
        assert.equal((await bad({ email: '' })).status, 400, 'contact form needs an email');
        assert.equal((await bad({ email: 'not-an-email' })).status, 400);
        assert.equal((await bad({ email: '"><script>alert(1)</script>@x.com' })).status, 400, 'no markup in the reply-to address');
        assert.equal((await bad({ phoneNo: 'call me maybe' })).status, 400);
        assert.equal((await bad({ phoneNo: '12' })).status, 400);
        assert.equal((await bad({ fullName: { $gt: '' } })).status, 400, 'objects are not strings');
        assert.equal(await Feedback.countDocuments(), 0);
        // the Feedback form still allows no email
        const ok = await call(feedback.submitFeedback, { body: { fullName: 'Ram', phoneNo: '+977 980-0000012', feedback: 'Nice' } });
        assert.equal(ok.status, 201);
      });

      await scenario('a filled honeypot looks like success but saves and sends nothing', async () => {
        await setFooterEmail('help@stayhaven.com.np');
        const res = await call(feedback.submitFeedback, { body: contactBody({ website: 'http://spam.example' }) });
        assert.equal(res.status, 201);
        await settle();
        assert.equal(await Feedback.countDocuments(), 0);
        assert.equal(fake.seen.length, 0);
      });

      await scenario('control characters are stripped, line breaks in the message kept', async () => {
        await call(feedback.submitFeedback, { body: contactBody({ fullName: 'Sita\u0000 Gurung\u0007', feedback: 'Line one\r\nLine two\u0000' }) });
        const doc = await Feedback.findOne().lean();
        assert.equal(doc.fullName, 'Sita Gurung');
        assert.equal(doc.feedback, 'Line one\nLine two');
      });

      await scenario('a reply is e-mailed to the visitor and saved only when the e-mail went out', async () => {
        await setFooterEmail('help@stayhaven.com.np');
        await call(feedback.submitFeedback, { body: contactBody({ subject: 'Feature my hotel' }) });
        const msg = await Feedback.findOne().lean();
        await fake.waitForMail();
        fake.seen.length = 0;
        const admin = { _id: new mongoose.Types.ObjectId(), fullname: 'Super Admin' };
        const reply = (body, over = {}) => call(feedback.replyToMessage, { params: { id: String(msg._id) }, body, user: admin, ...over });

        assert.equal((await reply({ body: '   ' })).status, 400, 'empty reply');
        assert.equal((await reply({ body: 'x'.repeat(5001) })).status, 400, 'too long');
        assert.equal((await reply({ body: { $ne: '' } })).status, 400, 'not a string');
        assert.equal((await call(feedback.replyToMessage, { params: { id: 'nope' }, body: { body: 'Hi' } })).status, 404);
        assert.equal(fake.seen.length, 0, 'nothing sent for bad input');

        const ok = await reply({ body: 'Featuring costs Rs. 5,000 a month.\n<script>alert(1)</script>' });
        assert.equal(ok.status, 200);
        await fake.waitForMail();
        assert.equal(fake.seen.length, 1);
        const mail = fake.seen[0];
        assert.deepEqual(mail.to, [{ email: 'sita@guest.test' }]);
        assert.deepEqual(mail.replyTo, { email: 'help@stayhaven.com.np' }, 'answers go to support');
        assert.equal(mail.subject, 'Re: Feature my hotel');
        assert.ok(!mail.htmlContent.includes('<script>'), 'reply text is escaped');
        assert.equal(ok.body.data.replies.length, 1);
        assert.equal(ok.body.data.replies[0].sentByName, 'Super Admin');
        assert.equal(ok.body.data.status, 'reviewed', 'a new message becomes read');
        assert.ok(!('ipAddress' in ok.body.data));

        const done = await reply({ body: 'Booked you in.', resolve: true });
        assert.equal(done.body.data.status, 'resolved');
        assert.equal(done.body.data.replies.length, 2);

        // a failed e-mail does not save the reply
        fake.setRefuse(true);
        const failed = await reply({ body: 'This one bounces' });
        assert.equal(failed.status, 502);
        assert.equal((await Feedback.findById(msg._id).lean()).replies.length, 2);
        fake.setRefuse(false);

        // no email address on a Feedback-form message
        await call(feedback.submitFeedback, { body: { fullName: 'Ram', phoneNo: '9800000012', feedback: 'Nice' } });
        const noMail = await Feedback.findOne({ fullName: 'Ram' }).lean();
        assert.equal((await call(feedback.replyToMessage, { params: { id: String(noMail._id) }, body: { body: 'Thanks' }, user: admin })).status, 422);

        // email service not configured
        const key = process.env.BREVO_API_KEY; delete process.env.BREVO_API_KEY;
        const smtp = [process.env.SMTP_USER, process.env.SMTP_PASS]; delete process.env.SMTP_USER; delete process.env.SMTP_PASS;
        assert.equal((await reply({ body: 'Hello' })).status, 503);
        process.env.BREVO_API_KEY = key;
        if (smtp[0] !== undefined) process.env.SMTP_USER = smtp[0];
        if (smtp[1] !== undefined) process.env.SMTP_PASS = smtp[1];
      });

      await scenario('the superadmin inbox lists, filters, searches, updates and deletes', async () => {
        for (let i = 1; i <= 3; i += 1) await call(feedback.submitFeedback, { body: contactBody({ fullName: `Guest ${i}`, subject: `Topic ${i}` }) });
        await call(feedback.submitFeedback, { body: { fullName: 'Ram', phoneNo: '9800000012', feedback: 'Love the maps' } });

        const all = await call(feedback.listMessages, { query: { limit: '2' } });
        assert.equal(all.body.pagination.total, 4);
        assert.equal(all.body.pagination.pages, 2);
        assert.equal(all.body.data.length, 2);
        assert.deepEqual(all.body.summary, { pending: 4, contact: 3, feedback: 1 });
        assert.ok(!('ipAddress' in all.body.data[0]), 'the visitor IP is never sent');

        const contactOnly = await call(feedback.listMessages, { query: { source: 'contact' } });
        assert.equal(contactOnly.body.data.length, 3);
        const found = await call(feedback.listMessages, { query: { search: 'topic 2' } });
        assert.equal(found.body.data.length, 1);
        assert.equal(found.body.data[0].fullName, 'Guest 2');
        const odd = await call(feedback.listMessages, { query: { search: '(((' } });
        assert.equal(odd.status, 200, 'a search with regex characters is safe');

        const target = found.body.data[0];
        const bad = await call(feedback.updateFeedbackStatus, { params: { id: String(target._id) }, body: { status: 'nope' } });
        assert.equal(bad.status, 400);
        const done = await call(feedback.updateFeedbackStatus, { params: { id: String(target._id) }, body: { status: 'resolved' } });
        assert.equal(done.body.data.status, 'resolved');
        const resolved = await call(feedback.listMessages, { query: { status: 'resolved' } });
        assert.equal(resolved.body.data.length, 1);
        assert.equal(resolved.body.summary.pending, 3);

        assert.equal((await call(feedback.deleteMessage, { params: { id: 'not-an-id' } })).status, 404);
        assert.equal((await call(feedback.deleteMessage, { params: { id: String(target._id) } })).status, 200);
        assert.equal((await call(feedback.deleteMessage, { params: { id: String(target._id) } })).status, 404);
        assert.equal(await Feedback.countDocuments(), 3);
      });
    });
  } finally {
    fake.server.close();
    for (const [k, v] of Object.entries({ BREVO_API_KEY: saved.key, BREVO_API_URL: saved.url, SUPPORT_EMAIL: saved.support, SENDER_EMAIL: saved.sender })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
