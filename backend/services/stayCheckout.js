import { Invoice } from '../models/invoice.schema.js';
import { ActivityLog } from '../models/activityLog.schema.js';
import { AppError } from '../middleware/errorHandler.js';
import { stayOutstanding } from './diningSessionService.js';
import { round2 } from './diningBilling.js';
import { effectiveRole } from '../utils/roles.js';

// Roles that may let a guest leave with money still owed (e.g. billed to a
// company account). Receptionists must collect or ask a supervisor.
export const BALANCE_OVERRIDE_ROLES = ['manager', 'hoteladmin', 'owner'];

/**
 * Everything a stay still owes: the room (invoice balance, or the booking
 * total minus what was paid when no invoice exists yet) plus open
 * room-service bills, and how many room-service orders are still cooking.
 */
export async function stayBalance(booking, dbSession = null) {
  const invoices = await Invoice.find({ booking: booking._id }).select('balance status').session(dbSession).lean();
  let room;
  if (invoices.length > 0) {
    room = invoices.reduce((sum, inv) => sum + (inv.status === 'cancelled' ? 0 : Math.max(0, Number(inv.balance) || 0)), 0);
  } else {
    room = booking.paymentStatus === 'paid' ? 0 : Math.max(0, (Number(booking.totalAmount) || 0) - (Number(booking.paidAmount) || 0));
  }
  const { roomService, kitchenOrders, tabs } = await stayOutstanding(booking, dbSession);
  room = round2(room);
  return { room, roomService, total: round2(room + roomService), kitchenOrders, roomServiceBills: tabs.map(String) };
}

/**
 * Stops a check-out while the stay owes money or has room-service food still
 * being prepared. A manager, hotel admin or owner may override the balance
 * (not the kitchen check) with a written reason, which is logged.
 * Returns the balance so the caller can report it.
 */
export async function assertCheckoutAllowed({ booking, user, allowOutstanding = false, reason = '', dbSession = null }) {
  const balance = await stayBalance(booking, dbSession);
  if (balance.kitchenOrders > 0) {
    const err = new AppError(
      `${balance.kitchenOrders} room-service order${balance.kitchenOrders === 1 ? ' is' : 's are'} still being prepared for this room. Deliver or cancel ${balance.kitchenOrders === 1 ? 'it' : 'them'} before check-out.`,
      409,
    );
    err.code = 'KITCHEN_ORDERS_OPEN';
    err.data = balance;
    throw err;
  }
  if (balance.total <= 0) return balance;

  const role = effectiveRole(user);
  if (!allowOutstanding) {
    const parts = [
      balance.room > 0 ? `room Rs ${balance.room.toFixed(2)}` : null,
      balance.roomService > 0 ? `room service Rs ${balance.roomService.toFixed(2)}` : null,
    ].filter(Boolean).join(' and ');
    const err = new AppError(`Rs ${balance.total.toFixed(2)} is still due (${parts}). Take payment before check-out.`, 409);
    err.code = 'OUTSTANDING_BALANCE';
    err.data = { ...balance, canOverride: BALANCE_OVERRIDE_ROLES.includes(role) };
    throw err;
  }
  if (!BALANCE_OVERRIDE_ROLES.includes(role)) {
    const err = new AppError('Only a manager, hotel admin or owner can check out a guest with a balance due.', 403);
    err.code = 'OVERRIDE_NOT_ALLOWED';
    throw err;
  }
  const note = typeof reason === 'string' ? reason.trim() : '';
  if (note.length < 5 || note.length > 300) {
    throw new AppError('Give a reason (5 to 300 characters) for checking out with a balance due.', 400);
  }
  await ActivityLog.create([{
    hotel: booking.hotel, company: booking.company,
    entityType: 'booking', entityId: String(booking.bookingId || booking._id),
    action: 'checkout-with-balance',
    description: `Checked out with Rs ${balance.total.toFixed(2)} due. Reason: ${note}`,
    icon: 'AlertTriangle', color: '#f59e0b',
    actor: user?._id, actorName: user?.fullname,
  }], dbSession ? { session: dbSession } : undefined);
  return balance;
}
