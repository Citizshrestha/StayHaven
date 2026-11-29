import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';
import { installWalletGatewayMock } from './helpers/walletGatewayMock.js';

// Membership: a guest pays StayHaven (wallet, card or bank transfer), the plan
// starts, renews without losing time, and takes its discount off new bookings.
test('memberships against an owned ephemeral replica set', { timeout: 600000 }, async (t) => {
  const previousSecret = process.env.STRIPE_SECRET_KEY;
  const previousPublic = process.env.STRIPE_PUBLISHABLE_KEY;
  process.env.STRIPE_SECRET_KEY = 'sk_test_abcdefghijklmnopqrstuvwxyz0123456789';
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_abcdefghijklmnopqrstuvwxyz0123456789';
  const stripe = await import('../services/paymentGatewayService.js');
  const intents = new Map();
  let created = 0;
  stripe.__setStripeClientForTests({ paymentIntents: {
    create: async (request) => {
      const id = `pi_member${String(++created).padStart(3, '0')}`;
      const intent = { id, client_secret: `${id}_secret_test`, amount: request.amount, amount_received: 0, currency: request.currency, status: 'requires_payment_method' };
      intents.set(id, intent);
      return intent;
    },
    retrieve: async (id) => intents.get(id),
  } });
  const payIntent = (id) => { const i = intents.get(id); i.status = 'succeeded'; i.amount_received = i.amount; };

  try {
    await withEphemeralWalletDatabase(async (db) => {
      const gateway = installWalletGatewayMock();
      try {
        const { walletFixtures } = await import('./helpers/walletFixtures.js');
        const wallet = await import('../services/walletPaymentService.js');
        const cards = await import('../services/cardPaymentService.js');
        const members = await import('../services/membershipService.js');
        const { PaymentProof } = await import('../models/paymentProof.schema.js');
        const proofOf = async (owner) => String((await PaymentProof.create({ user: owner._id, data: Buffer.from('png'), contentType: 'image/png' }))._id);
        // Every bank transfer carries the member's screenshot unless a test says otherwise.
        const submitWithProof = async (args) => members.submitBankTransfer({ proofId: await proofOf(args.user), ...args });
        const { bookingQuote } = await import('../utils/paymentMoney.js');
        const { Membership } = await import('../models/Membership.model.js');
        const { MembershipPurchase: Purchase } = await import('../models/membershipPurchase.schema.js');
        const { WalletPaymentAttempt: Attempt } = await import('../models/walletPaymentAttempt.schema.js');
        const { CardPaymentAttempt } = await import('../models/cardPaymentAttempt.schema.js');
        const { PlatformSettings } = await import('../models/platformSettings.model.js');
        const { Booking } = await import('../models/booking.schema.js');
        const { User } = await import('../models/user.schema.js');
        await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

        const scenario = (name, run) => t.test(name, async () => {
          await db.reset();
          gateway.calls.length = 0;
          gateway.payments.clear();
          intents.clear();
          const f = await walletFixtures();
          const tier = (overrides = {}) => Membership.create({ tierName: 'Gold', price: 1500, billingCycle: 'yearly', discountPercent: 10, status: 'published', isActive: true, ...overrides });
          const admin = await User.create({ fullname: 'Super', username: 'super-m', email: 'super-m@x.test', password: 'isolated-tests-only' });
          await run({ ...f, tier, admin });
        });
        const buy = async (user, tierDoc, method = 'khalti') =>
          wallet.initiateMembershipWallet({ user, tierId: String(tierDoc._id), gateway: method, idempotencyKey: randomUUID() });
        const settle = async (result) => wallet.reconcilePayment(result.paymentAttemptId);
        const enableBank = () => PlatformSettings.findByIdAndUpdate('singleton', { $set: { membershipBankAccount: { enabled: true, accountName: 'StayHaven Pvt Ltd', bankName: 'Test Bank', accountNumber: 'SH1234567890' } } }, { upsert: true });
        const daysFromNow = (d) => new Date(Date.now() + d * 86400000);

        await t.test('the quote takes the discount off the room price before VAT', () => {
          assert.deepEqual(bookingQuote(2500, 2, 13, 10), { subtotalPaisa: 450000, taxPaisa: 58500, totalPaisa: 508500, taxRate: 13, listPricePaisa: 500000, discountPaisa: 50000, discountPercent: 10 });
          const plain = bookingQuote(2500, 2, 13);
          assert.equal(plain.totalPaisa, 565000);
          assert.deepEqual(Object.keys(plain), ['subtotalPaisa', 'taxPaisa', 'totalPaisa', 'taxRate'], 'No discount fields without a discount');
          assert.deepEqual(bookingQuote(2500, 2, 13, 0), plain);
          assert.throws(() => bookingQuote(1000, 1, 13, 80), /discount/);
          assert.throws(() => bookingQuote(1000, 1, 13, -1), /discount/);
        });

        await t.test('a plan ends on the same day next month or year, never overflowing', () => {
          assert.equal(members.addCycle(new Date('2027-01-31T10:00:00Z'), 'monthly').toISOString(), '2027-02-28T10:00:00.000Z');
          assert.equal(members.addCycle(new Date('2028-02-29T10:00:00Z'), 'yearly').toISOString(), '2029-02-28T10:00:00.000Z');
          assert.equal(members.addCycle(new Date('2027-03-15T10:00:00Z'), 'monthly').toISOString(), '2027-04-15T10:00:00.000Z');
        });

        for (const method of ['khalti', 'esewa']) {
          await scenario(`${method}: payment starts the plan once and replays change nothing`, async ({ user, tier }) => {
            const gold = await tier();
            const result = await buy(user, gold, method);
            assert.equal(result.requiresRedirect, true);
            const attempt = await Attempt.findById(result.paymentAttemptId);
            assert.equal(attempt.targetType, 'membership');
            assert.equal(attempt.hotel, undefined);
            assert.equal(attempt.amountPaisa, 150000);
            assert.equal(await members.getMemberDiscount(user._id), null, 'Nothing is active before payment is verified');
            assert.equal((await settle(result)).status, 'succeeded');
            await settle(result);
            await settle(result);
            const active = await Purchase.find({ user: user._id, status: 'active' });
            assert.equal(active.length, 1);
            assert.equal(active[0].pricePaisa, 150000);
            assert.equal(active[0].discountPercent, 10);
            assert.equal(new Date(active[0].endsAt).getUTCFullYear() - new Date(active[0].startsAt).getUTCFullYear() >= 0, true);
            const discount = await members.getMemberDiscount(user._id);
            assert.equal(discount.percent, 10);
            assert.equal(discount.tierName, 'Gold');
            assert.equal((await Attempt.findById(attempt._id)).notificationPending, true);
          });
        }

        await scenario('price and discount are copied at purchase time; editing the plan later changes nothing', async ({ user, tier }) => {
          const gold = await tier();
          await settle(await buy(user, gold));
          await Membership.updateOne({ _id: gold._id }, { $set: { price: 9000, discountPercent: 40 } });
          const discount = await members.getMemberDiscount(user._id);
          assert.equal(discount.percent, 10);
          assert.equal((await Purchase.findOne({ user: user._id, status: 'active' })).pricePaisa, 150000);
        });

        await scenario('plans that are drafts, hidden or free cannot be bought', async ({ user, tier }) => {
          await assert.rejects(buy(user, await tier({ status: 'draft' })), /not available/);
          await assert.rejects(buy(user, await tier({ isActive: false })), /not available/);
          await assert.rejects(buy(user, await tier({ price: 0 })), /cannot be bought online/);
          await assert.rejects(buy(user, await tier({ billingCycle: undefined })), /billing period/);
          await assert.rejects(wallet.initiateMembershipWallet({ user, tierId: 'not-an-id', gateway: 'khalti', idempotencyKey: randomUUID() }), /Invalid payment resource/);
          assert.equal(await Purchase.countDocuments(), 0);
        });

        await scenario('staff accounts cannot join', async ({ user, tier }) => {
          user.companyRole = 'receptionist';
          await assert.rejects(buy(user, await tier()), /Only guest accounts/);
        });

        await scenario('one plan at a time: another plan is refused, early renewal is refused', async ({ user, tier }) => {
          const gold = await tier();
          const silver = await tier({ tierName: 'Silver', price: 500, discountPercent: 5 });
          await settle(await buy(user, gold));
          await assert.rejects(buy(user, silver), /already have an active Gold membership/);
          await assert.rejects(buy(user, gold), /renew it in the last 30 days/);
          assert.equal(await Purchase.countDocuments({ status: 'active' }), 1);
        });

        await scenario('renewing in the last 30 days adds a full period after the current end', async ({ user, tier }) => {
          const gold = await tier({ billingCycle: 'monthly', price: 200 });
          await settle(await buy(user, gold));
          const first = await Purchase.findOne({ user: user._id, status: 'active' });
          const endsSoon = daysFromNow(10);
          await Purchase.updateOne({ _id: first._id }, { $set: { endsAt: endsSoon } });
          await settle(await buy(user, gold));
          const rows = await Purchase.find({ user: user._id }).sort({ createdAt: 1 });
          assert.deepEqual(rows.map((p) => p.status), ['superseded', 'active']);
          assert.equal(rows[1].endsAt.toISOString(), members.addCycle(endsSoon, 'monthly').toISOString());
          assert.equal(String(rows[1].renewalOf), String(rows[0]._id));
          assert.equal(await Purchase.countDocuments({ user: user._id, status: 'active' }), 1);
        });

        await scenario('an ended plan can be replaced by a different plan', async ({ user, tier }) => {
          const gold = await tier();
          const silver = await tier({ tierName: 'Silver', price: 500, discountPercent: 5 });
          await settle(await buy(user, gold));
          await Purchase.updateOne({ user: user._id, status: 'active' }, { $set: { endsAt: daysFromNow(-1) } });
          assert.equal(await members.getMemberDiscount(user._id), null, 'An ended plan gives no discount even before the sweep runs');
          await settle(await buy(user, silver));
          assert.equal((await members.getMemberDiscount(user._id)).tierName, 'Silver');
          assert.deepEqual((await Purchase.find({ user: user._id }).sort({ createdAt: 1 })).map((p) => p.status), ['expired', 'active']);
        });

        await scenario('a cancelled wallet payment closes the purchase and the guest can try again', async ({ user, tier }) => {
          const gold = await tier();
          const result = await buy(user, gold);
          await assert.rejects(buy(user, gold), /already in progress/);
          gateway.payments.get((await Attempt.findById(result.paymentAttemptId)).providerReference).status = 'User canceled';
          assert.equal((await settle(result)).status, 'cancelled');
          assert.equal((await Purchase.findOne({ user: user._id })).status, 'cancelled');
          const again = await buy(user, gold);
          assert.equal((await settle(again)).status, 'succeeded');
        });

        await scenario('the same checkout key returns the same attempt, a reused key with other details is refused', async ({ user, tier }) => {
          const gold = await tier();
          const silver = await tier({ tierName: 'Silver', price: 500 });
          const key = randomUUID();
          const a = await wallet.initiateMembershipWallet({ user, tierId: String(gold._id), gateway: 'khalti', idempotencyKey: key });
          const b = await wallet.initiateMembershipWallet({ user, tierId: String(gold._id), gateway: 'khalti', idempotencyKey: key });
          assert.equal(a.paymentAttemptId, b.paymentAttemptId);
          assert.equal(await Purchase.countDocuments(), 1);
          await assert.rejects(wallet.initiateMembershipWallet({ user, tierId: String(silver._id), gateway: 'khalti', idempotencyKey: key }), /different payment details/);
        });

        await scenario('a verified payment that does not match is held for review, never dropped', async ({ user, admin, tier }) => {
          const gold = await tier();
          const result = await buy(user, gold);
          const attempt = await Attempt.findById(result.paymentAttemptId);
          gateway.payments.get(attempt.providerReference).total_amount = 100;
          const held = await settle(result);
          assert.equal(held.status, 'review');
          assert.equal(await members.getMemberDiscount(user._id), null);
          await assert.rejects(buy(user, gold), /already in progress|needs review/);
          // The mismatch happens before the purchase is touched, so it stays waiting. A person settles it.
          await Purchase.updateOne({ user: user._id }, { $set: { status: 'review', reviewReason: 'gateway_identity_or_amount_mismatch' } });
          await assert.rejects(buy(user, gold), /needs review/);
          await assert.rejects(members.resolveReviewPurchase(String((await Purchase.findOne({ user: user._id }))._id), admin._id, 'activate', ''), /short note/);
          const out = await members.resolveReviewPurchase(String((await Purchase.findOne({ user: user._id }))._id), admin._id, 'activate', 'Checked Khalti dashboard');
          assert.equal(out.status, 'active');
          await assert.rejects(members.resolveReviewPurchase(String(out._id), admin._id, 'activate', 'again'), /under review/);
        });

        await scenario('card: payment starts the plan; the same open card form is reused; replay is safe', async ({ user, tier }) => {
          const gold = await tier();
          const first = await cards.initiateCardMembership({ user, tierId: String(gold._id) });
          const second = await cards.initiateCardMembership({ user, tierId: String(gold._id) });
          assert.equal(first.paymentIntentId, second.paymentIntentId);
          assert.equal(created, 1, 'One Stripe payment intent for one open purchase');
          assert.equal(intents.get(first.paymentIntentId).amount, 150000);
          await assert.rejects(cards.finalizeCardPayment(first.paymentIntentId, user._id), /not complete/);
          assert.equal(await members.getMemberDiscount(user._id), null);
          payIntent(first.paymentIntentId);
          await cards.finalizeCardPayment(first.paymentIntentId, user._id);
          const replay = await cards.finalizeCardPayment(first.paymentIntentId, user._id);
          assert.equal(replay.alreadyProcessed, true);
          assert.equal((await members.getMemberDiscount(user._id)).percent, 10);
          assert.equal(await Purchase.countDocuments({ status: 'active' }), 1);
          assert.equal((await CardPaymentAttempt.findOne({ targetType: 'membership' })).hotel, undefined);
        });

        await scenario('card: someone else cannot finish the guest\'s payment', async ({ user, stranger, tier }) => {
          const first = await cards.initiateCardMembership({ user, tierId: String((await tier())._id) });
          payIntent(first.paymentIntentId);
          await assert.rejects(cards.finalizeCardPayment(first.paymentIntentId, stranger._id), /not found/);
          assert.equal(await Purchase.countDocuments({ status: 'active' }), 0);
        });

        await scenario('bank transfer: needs an account, a real reference, and is reviewed by a person', async ({ user, admin, stranger, tier }) => {
          const gold = await tier();
          await assert.rejects(submitWithProof({ user, tierId: String(gold._id), reference: 'REF-12345' }), /not available/);
          await enableBank();
          await assert.rejects(submitWithProof({ user, tierId: String(gold._id), reference: '12' }), /reference number/);
          await assert.rejects(submitWithProof({ user, tierId: String(gold._id), reference: '<script>alert(1)</script>' }), /reference number/);
          await assert.rejects(members.submitBankTransfer({ user, tierId: String(gold._id), reference: 'REF-12345' }), /screenshot/);
          await assert.rejects(members.submitBankTransfer({ user, tierId: String(gold._id), reference: 'REF-12345', proofId: await proofOf(stranger) }), /screenshot/,
            'someone else\'s screenshot cannot be used');
          const sent = await submitWithProof({ user, tierId: String(gold._id), reference: ' REF-12345 ' });
          assert.equal(sent.purchase.status, 'awaiting_verification');
          const listed = (await members.listPurchases({ status: 'awaiting_verification' })).items[0];
          assert.equal(listed.proofPath, `/superadmin/memberships/${sent.purchase.id}/proof`, 'the superadmin can open the screenshot');
          assert.equal((await members.purchaseProofImage(sent.purchase.id)).data.toString(), 'png');
          assert.equal(sent.purchase.bankReference, 'REF-12345');
          assert.equal(sent.account.accountNumber, 'SH1234567890');
          assert.equal(await members.getMemberDiscount(user._id), null, 'No discount until the transfer is approved');
          await assert.rejects(submitWithProof({ user, tierId: String(gold._id), reference: 'REF-99999' }), /waiting for StayHaven/);
          await assert.rejects(submitWithProof({ user: stranger, tierId: String(gold._id), reference: 'ref-12345' }), /already submitted/);
          const purchaseId = sent.purchase.id;
          const approved = await members.approveBankPurchase(purchaseId, admin._id);
          assert.equal(approved.status, 'active');
          assert.equal(String(approved.bank.reviewedBy), String(admin._id));
          assert.equal((await members.getMemberDiscount(user._id)).percent, 10);
          await assert.rejects(members.approveBankPurchase(purchaseId, admin._id), /already reviewed/);
          await assert.rejects(members.rejectBankPurchase(purchaseId, admin._id, 'too late'), /already reviewed/);
        });

        await scenario('bank transfer: a rejection tells the guest why and frees them to try again', async ({ user, admin, tier }) => {
          const gold = await tier();
          await enableBank();
          const sent = await submitWithProof({ user, tierId: String(gold._id), reference: 'WRONG-111' });
          await assert.rejects(members.rejectBankPurchase(sent.purchase.id, admin._id, ' '), /short reason/);
          const rejected = await members.rejectBankPurchase(sent.purchase.id, admin._id, 'No such transfer in the statement');
          assert.equal(rejected.status, 'rejected');
          const state = await members.getMyMembershipState(user._id);
          assert.equal(state.active, null);
          assert.equal(state.pending, null);
          assert.equal(state.history[0].rejectReason, 'No such transfer in the statement');
          const retry = await submitWithProof({ user, tierId: String(gold._id), reference: 'WRONG-111' });
          assert.equal(retry.purchase.status, 'awaiting_verification');
        });

        await scenario('two admins approving the same transfer activate it once', async ({ user, admin, tier }) => {
          await enableBank();
          const sent = await submitWithProof({ user, tierId: String((await tier())._id), reference: 'RACE-0001' });
          const results = await Promise.allSettled([members.approveBankPurchase(sent.purchase.id, admin._id), members.approveBankPurchase(sent.purchase.id, admin._id)]);
          assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
          assert.equal(await Purchase.countDocuments({ user: user._id, status: 'active' }), 1);
        });

        await scenario('cancel and extend: only running plans, with a reason and a sensible length', async ({ user, admin, tier }) => {
          await settle(await buy(user, await tier()));
          const row = await Purchase.findOne({ user: user._id, status: 'active' });
          const before = row.endsAt.getTime();
          await assert.rejects(members.extendMembership(String(row._id), 0), /1 to 366/);
          await assert.rejects(members.extendMembership(String(row._id), 400), /1 to 366/);
          await assert.rejects(members.extendMembership(String(row._id), 2.5), /1 to 366/);
          const longer = await members.extendMembership(String(row._id), 30);
          assert.equal(longer.endsAt.getTime() - before, 30 * 86400000);
          assert.equal(longer.extendedDays, 30);
          await assert.rejects(members.cancelMembership(String(row._id), admin._id, ''), /short reason/);
          const cancelled = await members.cancelMembership(String(row._id), admin._id, 'Member asked to cancel');
          assert.equal(cancelled.status, 'cancelled');
          assert.equal(await members.getMemberDiscount(user._id), null);
          await assert.rejects(members.cancelMembership(String(row._id), admin._id, 'again'), /Only an active/);
          await assert.rejects(members.extendMembership(String(row._id), 5), /running membership/);
          const rebuy = await buy(user, await tier({ tierName: 'Gold 2' }));
          assert.equal((await settle(rebuy)).status, 'succeeded');
        });

        await scenario('the expiry sweep marks ended plans and frees the member', async ({ user, tier }) => {
          await settle(await buy(user, await tier()));
          await Purchase.updateOne({ user: user._id }, { $set: { endsAt: daysFromNow(-2) } });
          assert.equal(await members.expireDueMemberships(), 1);
          const row = await Purchase.findOne({ user: user._id });
          assert.equal(row.status, 'expired');
          assert.equal(row.activeKey, undefined);
          assert.equal((await members.getMyMembershipState(user._id)).active, null);
        });

        await scenario('admin list filters, searches, and reports money and counts', async ({ user, tier }) => {
          await enableBank();
          await settle(await buy(user, await tier()));
          const other = await User.create({ fullname: 'Sita Rai', username: 'sita-rai', email: 'sita@x.test', password: 'isolated-tests-only' });
          await submitWithProof({ user: other, tierId: String((await Membership.findOne())._id), reference: 'SITA-5555' });
          const all = await members.listPurchases({});
          assert.equal(all.total, 2);
          assert.deepEqual(all.stats, { activeMembers: 1, awaitingVerification: 1, revenue: 1500 });
          assert.equal((await members.listPurchases({ status: 'awaiting_verification' })).items[0].member.email, 'sita@x.test');
          assert.equal((await members.listPurchases({ q: 'sita' })).total, 1);
          assert.equal((await members.listPurchases({ q: '.*' })).total, 0, 'Search text is never a pattern');
          assert.equal((await members.listPurchases({ status: 'current' })).total, 1);
          await assert.rejects(members.listPurchases({ status: '$ne' }), /Unknown status/);
        });

        await scenario('a member\'s wallet booking is priced with the discount, before VAT, and stored', async ({ user, body, tier }) => {
          await settle(await buy(user, await tier()));
          const checkout = await wallet.createWalletBooking({ user, body, idempotencyKey: randomUUID() });
          const attempt = await Attempt.findById(checkout.paymentAttemptId);
          const booking = await Booking.findById(attempt.targetId).lean();
          // 2 nights x 1000 = 2000, 10% off = 1800, VAT 13% = 234, total 2034.
          assert.equal(attempt.amountPaisa, 203400);
          assert.equal(booking.totalAmount, 2034);
          assert.deepEqual(booking.priceBreakdown, { subtotalPaisa: 180000, taxPaisa: 23400, totalPaisa: 203400, taxRate: 13, listPricePaisa: 200000, discountPaisa: 20000, discountPercent: 10 });
          assert.equal(gateway.initiationCalls().pop().body.amount, 203400);
        });

        await scenario('a guest who is not a member pays the full price', async ({ user, body }) => {
          const checkout = await wallet.createWalletBooking({ user, body, idempotencyKey: randomUUID() });
          const booking = await Booking.findById((await Attempt.findById(checkout.paymentAttemptId)).targetId).lean();
          assert.equal(booking.totalAmount, 2260);
          assert.equal(booking.priceBreakdown.discountPaisa, undefined);
        });

        await scenario('a plan that ended gives no discount on a new booking', async ({ user, body, tier }) => {
          await settle(await buy(user, await tier()));
          await Purchase.updateOne({ user: user._id }, { $set: { endsAt: daysFromNow(-1) } });
          const checkout = await wallet.createWalletBooking({ user, body, idempotencyKey: randomUUID() });
          assert.equal((await Attempt.findById(checkout.paymentAttemptId)).amountPaisa, 226000);
        });

        await scenario('the member discount is kept when the paid booking becomes an invoice', async ({ user, body, tier }) => {
          const { Invoice } = await import('../models/invoice.schema.js');
          await settle(await buy(user, await tier()));
          const checkout = await wallet.createWalletBooking({ user, body, idempotencyKey: randomUUID() });
          assert.equal((await settle(checkout)).status, 'succeeded');
          const invoice = await Invoice.findOne().lean();
          assert.equal(invoice.charges.room, 1800);
          assert.equal(invoice.charges.discount, 200);
          assert.equal(invoice.charges.tax, 234);
          assert.equal(invoice.charges.total, 2034);
          assert.equal(invoice.charges.room + invoice.charges.tax, invoice.charges.total);
        });
      } finally { gateway.restore(); }
    });
  } finally {
    stripe.__setStripeClientForTests(undefined);
    if (previousSecret === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = previousSecret;
    if (previousPublic === undefined) delete process.env.STRIPE_PUBLISHABLE_KEY; else process.env.STRIPE_PUBLISHABLE_KEY = previousPublic;
  }
});
