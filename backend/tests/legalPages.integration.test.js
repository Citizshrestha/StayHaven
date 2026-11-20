import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// FAQ, Privacy Policy and Terms of Service: drafts stay private, publishing
// makes numbered versions, live figures fill {{placeholders}}, two editors
// can't overwrite each other, and sign-up records the versions agreed to.
test('FAQ, privacy and terms pages', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { OTP } = await import('../models/otp.schema.js');
    const { FooterContent } = await import('../models/FooterContent.model.js');
    const { LegalDocumentVersion } = await import('../models/legalDocument.model.js');
    const { FaqItem } = await import('../models/faqItem.model.js');
    const { AuditLog } = await import('../models/auditLog.model.js');
    const pages = await import('../controllers/content/pages.controller.js');
    const auth = await import('../controllers/authController.js');
    const { clearLegalFactsCache } = await import('../services/legalFacts.js');
    const { refundFor, CANCELLATION_POLICY } = await import('../utils/cancellationPolicy.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, user, req = {}) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        status(c) { this.statusCode = c; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
        cookie() { return this; },
      };
      const next = (err) => (err?.statusCode ? resolve({ status: err.statusCode, body: { message: err.message } }) : reject(err));
      Promise.resolve(handler({ params: {}, query: {}, body: {}, headers: {}, ip: '127.0.0.1', get: () => '', ...req, user }, res, next)).catch(next);
    });

    const admin = (await User.create({ fullname: 'Site Admin', username: 'site-admin', email: 'admin@legal.test', password: 'isolated-tests-only' })).toObject();
    await FooterContent.create({ contactInfo: { email: 'help@stayhaven.test', phone: '+977 1 5550000' }, status: 'published', isActive: true });
    clearLegalFactsCache();

    // ── Nothing published yet ──
    let res = await call(pages.getPublicLegal, null, { params: { kind: 'terms' } });
    assert.equal(res.status, 200);
    assert.equal(res.body.data, null, 'an unpublished page has no public content');
    res = await call(pages.getPublicLegal, null, { params: { kind: 'cookies' } });
    assert.equal(res.status, 404);
    res = await call(pages.getPagesSummary, null);
    assert.deepEqual(res.body.data, { faq: 0, privacy: null, terms: null, policy: { vatRate: 13, fullRefundHours: 48, partRefundHours: 24, partRefundPercent: 50 } });

    // ── Drafts are checked ──
    res = await call(pages.saveLegalDraft, admin, { params: { kind: 'terms' }, body: { title: 'Terms', sections: [{ heading: 'Refunds', body: '' }] } });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Section 1 .* has no text/);
    res = await call(pages.saveLegalDraft, admin, { params: { kind: 'terms' }, body: { title: 'Terms', sections: [{ heading: 'Refunds', body: 'Ask {{refundDays}}.' }] } });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Unknown placeholder \{\{refundDays\}\}/);

    // Start from the template and save it.
    res = await call(pages.getLegalTemplate, admin, { params: { kind: 'terms' } });
    const template = res.body.data;
    assert.ok(template.sections.length > 5);
    res = await call(pages.saveLegalDraft, admin, { params: { kind: 'terms' }, body: { ...template, sections: [...template.sections, { heading: '', body: '' }], baseUpdatedAt: null } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.draft.sections.length, template.sections.length, 'blank sections are dropped');
    assert.equal(res.body.data.hasUnpublishedChanges, true);
    const firstSave = res.body.data.draftUpdatedAt;

    // A second editor working from the old copy is stopped.
    res = await call(pages.saveLegalDraft, admin, { params: { kind: 'terms' }, body: { ...template, title: 'Other', baseUpdatedAt: null } });
    assert.equal(res.status, 409);

    // Drafts never reach the public page.
    res = await call(pages.getPublicLegal, null, { params: { kind: 'terms' } });
    assert.equal(res.body.data, null);

    // ── Publishing ──
    res = await call(pages.publishLegal, admin, { params: { kind: 'terms' }, body: { baseUpdatedAt: firstSave } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.published.version, 1);
    res = await call(pages.getPublicLegal, null, { params: { kind: 'terms' } });
    const live = res.body.data;
    assert.equal(live.version, 1);
    const text = live.sections.map((s) => s.body).join('\n');
    assert.ok(!text.includes('{{'), 'every placeholder is filled in');
    assert.ok(text.includes(`At least ${CANCELLATION_POLICY.fullRefundHours} hours before check-in: full refund`));
    assert.ok(text.includes('VAT of 13%'));
    assert.ok(text.includes('help@stayhaven.test'));

    // Same text again: nothing to publish.
    res = await call(pages.publishLegal, admin, { params: { kind: 'terms' }, body: {} });
    assert.equal(res.status, 409);
    assert.match(res.body.message, /Nothing has changed since version 1/);

    // A change needs a note for guests, then becomes version 2.
    let view = (await call(pages.getAdminLegal, admin, { params: { kind: 'terms' } })).body.data;
    const edited = { ...view.draft, intro: `${view.draft.intro} Updated.`, baseUpdatedAt: view.draftUpdatedAt };
    res = await call(pages.saveLegalDraft, admin, { params: { kind: 'terms' }, body: edited });
    assert.equal(res.status, 200);
    view = res.body.data;
    res = await call(pages.publishLegal, admin, { params: { kind: 'terms' }, body: { baseUpdatedAt: view.draftUpdatedAt } });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /what changed/);
    res = await call(pages.publishLegal, admin, { params: { kind: 'terms' }, body: { changeNote: 'Clearer introduction', baseUpdatedAt: view.draftUpdatedAt } });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.published.version, 2);
    assert.equal(await LegalDocumentVersion.countDocuments({ kind: 'terms' }), 2, 'each version is kept');
    res = await call(pages.getPublicLegal, null, { params: { kind: 'terms' }, query: { version: '1' } });
    assert.equal(res.body.data.version, 1);
    assert.equal(res.body.data.isCurrent, false);
    assert.equal(res.body.data.versions.length, 2);
    res = await call(pages.getPublicLegal, null, { params: { kind: 'terms' }, query: { version: '9' } });
    assert.equal(res.status, 404);

    // Discard goes back to what's live.
    view = (await call(pages.getAdminLegal, admin, { params: { kind: 'terms' } })).body.data;
    await call(pages.saveLegalDraft, admin, { params: { kind: 'terms' }, body: { ...view.draft, title: 'Half-finished', baseUpdatedAt: view.draftUpdatedAt } });
    view = (await call(pages.getAdminLegal, admin, { params: { kind: 'terms' } })).body.data;
    res = await call(pages.discardLegalDraft, admin, { params: { kind: 'terms' }, body: { baseUpdatedAt: view.draftUpdatedAt } });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.draft.title, template.title);
    assert.equal(res.body.data.hasUnpublishedChanges, false);
    res = await call(pages.discardLegalDraft, admin, { params: { kind: 'privacy' }, body: {} });
    assert.equal(res.status, 409, 'privacy was never published');
    assert.ok(await AuditLog.exists({ action: 'legal_publish' }), 'publishing is audited');

    // Publish privacy too.
    const privacy = (await call(pages.getLegalTemplate, admin, { params: { kind: 'privacy' } })).body.data;
    view = (await call(pages.saveLegalDraft, admin, { params: { kind: 'privacy' }, body: privacy })).body.data;
    assert.equal((await call(pages.publishLegal, admin, { params: { kind: 'privacy' }, body: { baseUpdatedAt: view.draftUpdatedAt } })).status, 200);

    // ── FAQ ──
    res = await call(pages.addStarterFaq, admin);
    assert.equal(res.status, 201);
    const added = res.body.data.added;
    assert.ok(added > 10);
    res = await call(pages.getPublicFaq, null);
    assert.equal(res.body.data.total, 0, 'starter questions are drafts until read');
    res = await call(pages.addStarterFaq, admin);
    assert.equal(res.status, 409, 'starters are not added twice');

    res = await call(pages.createFaq, admin, { body: { question: 'Hi?', answer: 'x', category: 'booking' } });
    assert.equal(res.status, 400);
    res = await call(pages.createFaq, admin, { body: { question: 'Can I bring my dog?', answer: 'Check the hotel page.', category: 'nope' } });
    assert.equal(res.status, 400);
    res = await call(pages.createFaq, admin, { body: { question: 'Can I bring my dog?', answer: 'Check the hotel page. VAT is {{vatRate}}%.', category: 'stay', status: 'published' } });
    assert.equal(res.status, 201);
    const dog = res.body.data;
    res = await call(pages.createFaq, admin, { body: { question: 'can i bring my dog?', answer: 'Again', category: 'stay' } });
    assert.equal(res.status, 409, 'the same question twice in one category');

    const cancel = await FaqItem.findOne({ category: 'cancellations', question: /money back/ }).lean();
    res = await call(pages.updateFaq, admin, { params: { id: String(cancel._id) }, body: { status: 'published' } });
    assert.equal(res.status, 200);
    res = await call(pages.getPublicFaq, null);
    assert.equal(res.body.data.total, 2);
    const answers = res.body.data.categories.flatMap((c) => c.items.map((i) => i.answer)).join('\n');
    assert.ok(answers.includes('VAT is 13%'));
    assert.ok(!answers.includes('{{'));

    // Reorder within a category, with a stale list refused.
    const stay = await FaqItem.find({ category: 'stay' }).sort({ displayOrder: 1 }).lean();
    const reversed = stay.map((i) => String(i._id)).reverse();
    res = await call(pages.reorderFaq, admin, { body: { category: 'stay', ids: reversed.slice(1) } });
    assert.equal(res.status, 409);
    res = await call(pages.reorderFaq, admin, { body: { category: 'stay', ids: reversed } });
    assert.equal(res.status, 200);
    assert.equal(String((await FaqItem.findOne({ category: 'stay' }).sort({ displayOrder: 1 }).lean())._id), reversed[0]);

    res = await call(pages.deleteFaq, admin, { params: { id: String(dog._id) } });
    assert.equal(res.status, 200);
    res = await call(pages.deleteFaq, admin, { params: { id: String(dog._id) } });
    assert.equal(res.status, 404);
    res = await call(pages.updateFaq, admin, { params: { id: 'not-an-id' }, body: { status: 'draft' } });
    assert.equal(res.status, 404);

    res = await call(pages.getPagesSummary, null);
    assert.equal(res.body.data.faq, 1);
    assert.equal(res.body.data.terms.version, 2);
    assert.equal(res.body.data.privacy.version, 1);

    // ── Sign-up records what was agreed to ──
    const form = { fullname: 'New Guest', username: 'new-guest', password: 'Str0ng!Passw0rd' };
    res = await call(auth.sendSignupOtp, null, { body: { email: 'new@legal.test', signupFormData: form } });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /agree to the Terms/);
    assert.equal(await OTP.countDocuments({ email: 'new@legal.test' }), 0);
    // No mail server here: development mode keeps the code when sending fails.
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      res = await call(auth.sendSignupOtp, null, { body: { email: 'new@legal.test', signupFormData: { ...form, acceptTerms: true } } });
    } finally {
      process.env.NODE_ENV = env;
    }
    const otp = await OTP.findOne({ email: 'new@legal.test', type: 'signup' }).lean();
    assert.ok(otp, `a code was issued (${res.status})`);
    assert.equal(otp.signupFormData.termsVersion, 2);
    res = await call(auth.verifySignupOtp, null, { body: { userId: 'new@legal.test', otp: otp.otp } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const guest = await User.findOne({ email: 'new@legal.test' }).lean();
    assert.equal(guest.legalAcceptance.termsVersion, 2);
    assert.equal(guest.legalAcceptance.privacyVersion, 1);
    assert.ok(guest.legalAcceptance.acceptedAt);

    res = await call(auth.registerUser, null, { body: { ...form, email: 'direct@legal.test' } });
    assert.equal(res.status, 400, 'direct sign-up also needs agreement');
    res = await call(auth.googleRegister, null, { body: { credential: 'x' } });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /agree to the Terms/);

    // ── One refund rule ──
    assert.deepEqual(refundFor(1000, 72), { percentage: 100, amount: 1000, policy: 'Full refund (cancelled 48+ hours before check-in)' });
    assert.equal(refundFor(1000, 30).amount, 500);
    assert.equal(refundFor(1000, 5).amount, 0);
    assert.equal(refundFor(1000, 5, true).amount, 1000, 'a hotel cancellation refunds everything');
    assert.equal(refundFor(0, 100).percentage, 0, 'nothing paid, nothing back');
  });
});
