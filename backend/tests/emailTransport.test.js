import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

// Mail over Brevo's HTTPS API (for hosts that block SMTP ports). A local fake
// Brevo stands in for api.brevo.com.
const startFakeBrevo = async () => {
  const seen = [];
  let mode = 'ok';
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v3/account') {
        if (req.headers['api-key'] === 'restricted-key') { res.statusCode = 403; return res.end(JSON.stringify({ message: 'Key not allowed' })); }
        if (req.headers['api-key'] !== 'good-key') { res.statusCode = 401; return res.end(JSON.stringify({ message: 'Key not found', code: 'unauthorized' })); }
        return res.end(JSON.stringify({ email: 'owner@example.test' }));
      }
      seen.push({ url: req.url, key: req.headers['api-key'], body: JSON.parse(raw || '{}') });
      if (mode === 'refuse') { res.statusCode = 400; return res.end(JSON.stringify({ code: 'invalid_parameter', message: 'Sender is not valid' })); }
      return res.end(JSON.stringify({ messageId: '<abc@brevo.test>' }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, seen, setMode: (m) => { mode = m; }, url: `http://127.0.0.1:${server.address().port}/v3` };
};

test('mail goes over Brevo HTTPS when BREVO_API_KEY is set', async () => {
  const fake = await startFakeBrevo();
  const saved = { key: process.env.BREVO_API_KEY, url: process.env.BREVO_API_URL, user: process.env.SMTP_USER, pass: process.env.SMTP_PASS };
  try {
    process.env.BREVO_API_URL = fake.url;
    delete process.env.SMTP_USER; delete process.env.SMTP_PASS;
    delete process.env.BREVO_API_KEY;
    const { transporter, sendEmail, emailConfigured } = await import('../config/nodemailer.js');
    assert.equal(emailConfigured(), false, 'nothing set means not configured');

    process.env.BREVO_API_KEY = 'good-key';
    assert.equal(emailConfigured(), true, 'the key alone is enough');

    const res = await sendEmail({
      from: '"StayHaven" <noreply@stayhaven.test>',
      to: 'Sita Gurung <sita@example.test>, ram@example.test',
      subject: 'Your stay',
      html: '<p>Hello</p>',
      text: 'Hello',
      replyTo: 'front@hotel.test',
      headers: { 'List-Unsubscribe': '<https://x.test/stop>' },
    });
    assert.equal(res.success, true);
    assert.equal(res.info.messageId, '<abc@brevo.test>');
    const sent = fake.seen[0];
    assert.equal(sent.url, '/v3/smtp/email');
    assert.equal(sent.key, 'good-key');
    assert.deepEqual(sent.body.sender, { name: 'StayHaven', email: 'noreply@stayhaven.test' });
    assert.deepEqual(sent.body.to, [{ name: 'Sita Gurung', email: 'sita@example.test' }, { email: 'ram@example.test' }]);
    assert.equal(sent.body.subject, 'Your stay');
    assert.equal(sent.body.htmlContent, '<p>Hello</p>');
    assert.equal(sent.body.textContent, 'Hello');
    assert.deepEqual(sent.body.replyTo, { email: 'front@hotel.test' });
    assert.equal(sent.body.headers['List-Unsubscribe'], '<https://x.test/stop>', 'stop-emails link header is kept');

    // transporter.sendMail (used by other controllers) takes the same path
    const info = await transporter.sendMail({ from: 'a@stayhaven.test', to: ['b@example.test'], subject: 'S', text: 'T' });
    assert.deepEqual(info.accepted, ['b@example.test']);
    assert.equal(fake.seen.length, 2);

    // a refusal comes back as an error with Brevo's reason
    fake.setMode('refuse');
    await assert.rejects(() => sendEmail({ from: 'x@stayhaven.test', to: 'y@example.test', subject: 'S', text: 'T' }), (e) => /Sender is not valid/.test(e.message) && e.responseCode === 400);

    // no recipient is refused before any request
    const before = fake.seen.length;
    await assert.rejects(() => transporter.sendMail({ from: 'a@stayhaven.test', to: '', subject: 'S', text: 'T' }), /sender and a recipient/);
    assert.equal(fake.seen.length, before);

    // verify: good key passes, bad key says so
    assert.equal(await transporter.verify(), true);
    process.env.BREVO_API_KEY = 'wrong-key';
    await assert.rejects(() => transporter.verify(), /Brevo rejected the API key/);
    // a restricted key (no account permission) is still a real key
    process.env.BREVO_API_KEY = 'restricted-key';
    assert.equal(await transporter.verify(), true);
  } finally {
    for (const [k, v] of Object.entries({ BREVO_API_KEY: saved.key, BREVO_API_URL: saved.url, SMTP_USER: saved.user, SMTP_PASS: saved.pass })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    await new Promise((r) => fake.server.close(r));
  }
});
