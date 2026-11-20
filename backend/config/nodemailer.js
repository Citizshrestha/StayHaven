import nodemailer from 'nodemailer';
import addressparser from 'nodemailer/lib/addressparser/index.js';
import dotenv from 'dotenv';

dotenv.config();

// ── Brevo over HTTPS ─────────────────────────────────────────────────────────
// Some hosts (Render's free plan, for one) block outgoing SMTP ports. Set
// BREVO_API_KEY and mail goes over HTTPS (port 443) instead, which they allow.
// Everything else in the app keeps calling transporter.sendMail / sendEmail.
export const brevoKey = () => (process.env.BREVO_API_KEY || '').trim();
const brevoUrl = () => (process.env.BREVO_API_URL || 'https://api.brevo.com/v3').replace(/\/$/, '');

// True when the server can send mail either way.
export const emailConfigured = () =>
  Boolean(brevoKey() || (process.env.SMTP_USER && process.env.SMTP_PASS));

const toAddresses = (value) => {
  const items = Array.isArray(value) ? value : value ? [value] : [];
  return items.flatMap((item) => {
    if (typeof item === 'string') {
      return addressparser(item).filter((a) => a.address)
        .map((a) => ({ email: a.address, ...(a.name ? { name: a.name } : {}) }));
    }
    if (item?.address) return [{ email: item.address, ...(item.name ? { name: item.name } : {}) }];
    return [];
  });
};
const asText = (v) => (v == null ? undefined : Buffer.isBuffer(v) ? v.toString('utf8') : String(v));

const brevoTransport = {
  name: 'brevo-api',
  version: '1',
  send(mail, done) {
    const d = mail.data || {};
    const sender = toAddresses(d.from)[0];
    const to = toAddresses(d.to);
    if (!sender || to.length === 0) return done(new Error('An email needs a sender and a recipient'));
    const body = {
      sender,
      to,
      subject: d.subject || '(no subject)',
      ...(d.html ? { htmlContent: asText(d.html) } : {}),
      ...(d.text ? { textContent: asText(d.text) } : {}),
    };
    if (!body.htmlContent && !body.textContent) body.textContent = ' ';
    const cc = toAddresses(d.cc); if (cc.length) body.cc = cc;
    const bcc = toAddresses(d.bcc); if (bcc.length) body.bcc = bcc;
    const replyTo = toAddresses(d.replyTo)[0]; if (replyTo) body.replyTo = replyTo;
    if (d.headers && typeof d.headers === 'object' && Object.keys(d.headers).length) body.headers = d.headers;
    if (Array.isArray(d.attachments) && d.attachments.length) {
      body.attachment = d.attachments.map((x) => ({
        name: x.filename || 'attachment',
        content: Buffer.isBuffer(x.content) ? x.content.toString('base64') : Buffer.from(String(x.content ?? ''), x.encoding === 'base64' ? 'base64' : 'utf8').toString('base64'),
      }));
    }
    fetch(`${brevoUrl()}/smtp/email`, {
      method: 'POST',
      headers: { 'api-key': brevoKey(), 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    }).then(async (res) => {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(json.message || `Brevo refused the email (HTTP ${res.status})`);
        err.code = json.code || 'EBREVO';
        err.responseCode = res.status;
        return done(err);
      }
      const accepted = to.map((t) => t.email);
      return done(null, { messageId: json.messageId, envelope: { from: sender.email, to: accepted }, accepted, rejected: [], response: 'Brevo API accepted the email' });
    }).catch((err) => done(err));
  },
  // A 403 means the key is real but restricted (no account-read permission). That is
  // fine: sending is checked when an email is actually sent.
  // Works with a callback (how nodemailer's own transports do it) or as a promise.
  verify(callback) {
    const run = new Promise((resolve, reject) => fetch(`${brevoUrl()}/account`, { headers: { 'api-key': brevoKey(), accept: 'application/json' }, signal: AbortSignal.timeout(10000) })
      .then((res) => (res.ok || res.status === 403 ? resolve(true) : reject(Object.assign(new Error(res.status === 401 ? 'Brevo rejected the API key' : `Brevo answered HTTP ${res.status}`), { code: 'EBREVO', responseCode: res.status }))))
      .catch(reject));
    if (typeof callback !== 'function') return run;
    run.then((ok) => callback(null, ok), (err) => callback(err));
    return undefined;
  },
};

const smtp = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: parseInt(process.env.SMTP_PORT) || 587,
  secure: process.env.SMTP_SECURE === 'true',
  // Fail fast on an unreachable/mis-set SMTP host instead of blocking the
  // caller for ~2 minutes (nodemailer's defaults) (REQ-public-6).
  connectionTimeout: 10000,
  greetingTimeout: 10000,
  socketTimeout: 15000,
  // ponytail: self-signed cert issue in dev environments, remove in production
  tls: process.env.NODE_ENV === 'production' ? {} : { rejectUnauthorized: false },
  auth: {
    // Gmail app passwords are shown with spaces (groups of 4) when created —
    // strip whitespace so a copy-pasted password doesn't fail auth (535).
    user: process.env.SMTP_USER?.trim(),
    pass: (process.env.SMTP_PASS || process.env.SMTP_PASSWORD)?.replace(/\s+/g, ''),
  },
});
const brevo = nodemailer.createTransport(brevoTransport);

// One mailer for the whole app. It picks Brevo's HTTPS API when BREVO_API_KEY is
// set, otherwise SMTP, each time it is used (so tests and env changes apply).
export const transporter = {
  options: smtp.options, // the SMTP timeouts, for the fail-fast test
  sendMail: (options) => (brevoKey() ? brevo : smtp).sendMail(options),
  verify: () => (brevoKey() ? brevo : smtp).verify(),
};

// Reusable function to send email
export const sendEmail = async (mailOptions) => {
  try {
    const info = await transporter.sendMail(mailOptions);
    // No recipient address in the log (PII).
    console.log('✅ Email sent:', info.messageId);
    return { success: true, message: "Email sent successfully", info };
  } catch (error) {
    console.error("❌ Email error:", {
      message: error.message,
      code: error.code,
      response: error.response || "No response",
    });
    // Throw error so callers can detect failure
    throw error;
  }
};

// Test email function (optional - for testing SMTP credentials)
export const testEmailConnection = async () => {
  const mailOptions = {
    from: process.env.SENDER_EMAIL,
    to: 'test@example.com',
    subject: 'Test Email from StayHaven',
    text: 'This is a test email to verify SMTP credentials.',
  };

  const result = await sendEmail(mailOptions);
  return result;
};
