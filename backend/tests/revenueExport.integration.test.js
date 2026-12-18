import assert from "node:assert/strict";
import test from "node:test";
import mongoose from "mongoose";
import { withEphemeralWalletDatabase } from "./helpers/ephemeralWalletDatabase.js";

test("monthly revenue reconciles local stay dates and cashier payouts", { timeout: 600000 }, async (t) => {
  await withEphemeralWalletDatabase(async () => {
    const { exportRevenueCSV } = await import("../controllers/exportController.js");
    const { Booking } = await import("../models/booking.schema.js");
    const { User } = await import("../models/user.schema.js");
    const { PaymentTransaction } = await import("../models/paymentTransaction.schema.js");
    const id = () => new mongoose.Types.ObjectId();
    const hotel = id(), company = id(), clerk = id(), manager = id();
    await User.collection.insertMany([
      { _id: clerk, company, companyRole: "receptionist", fullname: "Devi", username: "devi", email: "devi@example.test" },
      { _id: manager, company, companyRole: "manager", fullname: "Hari", username: "hari", email: "hari@example.test" },
    ]);
    const npt = (time) => new Date(`2026-${time}+05:45`);
    const first = npt("04-01T00:00"), last = npt("04-30T23:59:59.999");
    const before = npt("03-31T23:59:59.999"), after = npt("05-01T00:00");
    const guest = { hotel, status: "Checked-Out", createdAt: first, totalAmount: 1200 };
    await Booking.collection.insertMany([
      { ...guest, checkIn: npt("04-02T01:00"), checkOut: npt("04-03T16:00") },
      { ...guest, createdAt: before, checkIn: before, checkOut: after, checkedInAt: first, checkedOutAt: last },
      { ...guest, createdAt: before, checkIn: first, checkedInAt: before, checkOut: last, checkedOutAt: after },
      { ...guest, status: "Cancelled", checkIn: first, checkOut: last },
      { ...guest, hotel: id(), checkIn: first, checkOut: last },
    ]);
    const cash = { hotel, type: "capture", status: "captured", method: "cash", amount: 100,
      createdAt: first, processedBy: clerk, processedByName: "Devi" };
    const refund = { ...cash, type: "refund", status: "refunded", amount: 50, method: "card",
      createdAt: before, payoutRecordedAt: npt("04-20T01:00"), payoutMethod: "cash", payoutRecordedBy: manager };
    await PaymentTransaction.collection.insertMany([
      { ...cash },
      { ...cash, status: "settled", method: "card", amount: 800, createdAt: npt("04-10T12:00") },
      { ...cash, method: "bank-transfer", amount: 230, createdAt: last, processedBy: manager, processedByName: "Hari" },
      refund,
      { ...cash, createdAt: before }, { ...cash, createdAt: after }, { ...cash, hotel: id() },
      { ...cash, status: "pending" }, { ...cash, type: "adjustment" },
      { ...refund, createdAt: first, payoutRecordedAt: after }, { ...refund, status: "refund-approved" },
    ]);

    async function report(query = { year: "2026", month: "04" }) {
      const req = { user: { company, assignedProperties: [hotel] }, query };
      const res = { code: 200, status(code) { this.code = code; return this; },
        setHeader() {}, send(body) { this.body = body; }, json(body) { this.body = body; } };
      await exportRevenueCSV(req, res);
      return res;
    }
    async function rows() {
      const res = await report();
      assert.equal(res.code, 200);
      const [labels, ...data] = res.body.split("\n").map(line => line.slice(1, -1).split('","'));
      return data.map(row => Object.fromEntries(labels.map((key, i) => [key, row[i]])));
    }
    await t.test("includes both Nepal month boundaries, completed arrivals and prior-month reservations", async () => {
      const data = await rows();
      assert.equal(data.length, 31);
      assert.equal(data[0]["New Bookings"], "1");
      assert.equal(data[0]["Check-ins"], "1");
      assert.equal(data[1]["Check-ins"], "1");
      assert.equal(data[2]["Check-outs"], "1");
      assert.equal(data[29]["Check-outs"], "1");
      const totals = data.at(-1);
      assert.deepEqual(Object.values(totals).slice(0, 6), ["TOTAL", "1", "2", "2", "1200", "1130"]);
    });
    await t.test("attributes refunds to the payout date, tender and cashier", async () => {
      const data = await rows();
      assert.equal(data[0]["Payments Received"], "100");
      assert.equal(data[29]["Payments Received"], "230");
      assert.equal(data[19]["Net Payments"], "-50");
      const totals = data.at(-1);
      assert.equal(totals.Refunds, "50");
      assert.equal(totals["Net Payments"], "1080");
      assert.equal(totals[`Net | cash | Devi (${clerk})`], "100");
      assert.equal(totals[`Net | cash | Hari (${manager})`], "-50");
      assert.equal(totals[`Received | card | Devi (${clerk})`], "800");
      assert.equal(totals[`Received | bank-transfer | Hari (${manager})`], "230");
    });
    await t.test("keeps currencies separate and counts legacy returns without payout metadata", async () => {
      await PaymentTransaction.collection.insertMany([
        { ...cash, currency: "USD", amount: 0.1 }, { ...cash, currency: "USD", amount: 0.2 },
        { ...cash, currency: "USD", amount: 0.2, type: "refund", status: "refunded" },
      ]);
      const totals = (await rows()).filter(row => row.Date === "TOTAL");
      assert.deepEqual(totals.map(row => [row.Currency, row["Net Payments"]]), [["NPR", "1080"], ["USD", "0.1"]]);
    });
    await t.test("rejects malformed month and year values", async () => {
      for (const query of [{ month: "13" }, { year: "2026oops" }, { month: ["4"] }]) {
        assert.equal((await report(query)).code, 400);
      }
    });
    await t.test("a guest paying online is not named as a cashier", async () => {
      await PaymentTransaction.collection.insertOne({ ...cash, method: "online", processedBy: id(), processedByName: "Private Guest" });
      const totals = (await rows()).at(30);
      assert.equal(totals["Net | online | Unassigned"], "100");
      assert.ok(Object.keys(totals).every(key => !key.includes("Private Guest")));
    });
  });
});
