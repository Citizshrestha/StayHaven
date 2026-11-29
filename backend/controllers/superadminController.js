import { Booking } from '../models/booking.schema.js';
import { Hotel } from '../models/hotel.schema.js';
import { User } from '../models/user.schema.js';
import { Guest } from '../models/guest.schema.js';
import { Review } from '../models/review.model.js';
import { Payout } from '../models/payout.model.js';
import { HotelBill } from '../models/hotelBill.schema.js';
import { MembershipPurchase } from '../models/membershipPurchase.schema.js';
import { Commission } from '../models/commission.model.js';
import { parsePaging } from '../utils/searchQuery.js';
import { sumPaisa, fromPaisa, commissionPricer, COMMISSION_BOOKING_FIELDS, isStayHavenBooking } from '../services/platformFinance.js';

/**
 * Super Admin Controller
 * Production-ready implementations for superadmin dashboard
 */

// ═══════════════════════════════════════════
// Dashboard & Analytics
// ═══════════════════════════════════════════

const NPT_OFFSET_MS = (5 * 60 + 45) * 60 * 1000;
const DAY_MS = 86400000;
const PERIODS = { '24h': { unit: 'hour', count: 24 }, '7d': { unit: 'day', count: 7 }, '30d': { unit: 'day', count: 30 }, '90d': { unit: 'day', count: 90 } };

/**
 * Chart buckets for a dashboard period: the last 24 whole hours, or the last N
 * calendar days in Nepal time (today included, so far). The previous period is
 * the same length immediately before.
 */
export const periodBuckets = (period, now = new Date()) => {
  const { unit, count } = PERIODS[period] || PERIODS['7d'];
  const size = unit === 'hour' ? 3600000 : DAY_MS;
  const local = now.getTime() + NPT_OFFSET_MS;
  const currentStartLocal = local - (local % size); // start of this hour / today, Nepal time
  const first = currentStartLocal - (count - 1) * size - NPT_OFFSET_MS;
  const buckets = [];
  for (let i = 0; i < count; i += 1) {
    const start = new Date(first + i * size);
    const end = new Date(Math.min(first + (i + 1) * size, now.getTime() + 1));
    const l = new Date(start.getTime() + NPT_OFFSET_MS);
    const label = unit === 'hour'
      ? `${String(l.getUTCHours()).padStart(2, '0')}:00`
      : l.toLocaleDateString('en-GB', { weekday: count <= 7 ? 'short' : undefined, day: 'numeric', month: 'short', timeZone: 'UTC' });
    buckets.push({ start, end, label });
  }
  const startDate = new Date(first);
  const previousStartDate = new Date(first - count * size);
  return { buckets, startDate, previousStartDate };
};

/**
 * @desc    Get platform-wide metrics
 * @route   GET /api/v1/superadmin/dashboard/metrics
 * @access  Super Admin
 */
export const getDashboardMetrics = async (req, res) => {
  try {
    const { period = '7d' } = req.query;

    // Periods are whole calendar buckets in Nepal time (UTC+5:45, no daylight
    // saving), so the headline totals equal the sum of the chart's points.
    const now = new Date();
    const { buckets, startDate, previousStartDate } = periodBuckets(period, now);

    // Same population and formula as the Finance page: paid bookings that are
    // confirmed / checked-in / checked-out, commission at the configured rate.
    const revenueQuery = (from, to, toOp = '$lte') => ({
      createdAt: { $gte: from, [toOp]: to },
      status: { $in: ['Confirmed', 'Checked-In', 'Checked-Out'] },
      paymentStatus: 'paid',
    });
    const [allCurrentBookings, allPreviousBookings, pricer] = await Promise.all([
      Booking.find(revenueQuery(startDate, now)).select(`${COMMISSION_BOOKING_FIELDS} user createdAt`).lean(),
      Booking.find(revenueQuery(previousStartDate, startDate, '$lt')).select(`${COMMISSION_BOOKING_FIELDS} user`).lean(),
      commissionPricer(now),
    ]);
    // Only bookings made through StayHaven (website / app) are platform
    // business: walk-ins and bookings the hotel enters itself earn StayHaven
    // nothing, so they are left out of the booking value and the chart.
    const currentBookings = allCurrentBookings.filter(isStayHavenBooking);
    const previousBookings = allPreviousBookings.filter(isStayHavenBooking);

    const currentGross = sumPaisa(currentBookings, (b) => b.totalAmount);
    const previousGross = sumPaisa(previousBookings, (b) => b.totalAmount);
    const currentCommission = pricer.totals(currentBookings).commission;
    const previousCommission = pricer.totals(previousBookings).commission;

    // Commission now depends on each booking's source and hotel rate, so it has its own change %.
    const commissionChange = previousCommission > 0
      ? ((currentCommission - previousCommission) / previousCommission) * 100
      : 0;
    const revenueChange = previousGross > 0
      ? ((currentGross - previousGross) / previousGross) * 100
      : 0;

    // One point per bucket: what was booked and paid, and StayHaven's share.
    const series = buckets.map((b) => ({ start: b.start.toISOString(), end: b.end.toISOString(), label: b.label, revenuePaisa: 0, commissionPaisa: 0, bookings: 0 }));
    for (const booking of currentBookings) {
      const t = new Date(booking.createdAt).getTime();
      const i = buckets.findIndex((b) => t >= b.start.getTime() && t < b.end.getTime());
      if (i < 0) continue;
      const line = pricer.line(booking);
      series[i].revenuePaisa += line.grossPaisa;
      series[i].commissionPaisa += line.commissionPaisa;
      series[i].bookings += 1;
    }
    // Commission actually charged on the room charges in this period (hotel rates differ).
    const commissionBase = currentBookings.reduce((sum, b) => sum + pricer.line(b).basePaisa, 0);
    const effectiveRate = commissionBase > 0 ? Math.round((currentCommission / commissionBase) * 1000) / 10 : null;

    // Get active users count (users who logged in or made bookings in period)
    const activeUsers = await User.countDocuments({
      $or: [
        { lastLoginAt: { $gte: startDate } },
        { _id: { $in: allCurrentBookings.map(b => b.user).filter(Boolean) } }
      ]
    });

    const previousActiveUsers = await User.countDocuments({
      $or: [
        { lastLoginAt: { $gte: previousStartDate, $lt: startDate } },
        { _id: { $in: allPreviousBookings.map(b => b.user).filter(Boolean) } }
      ]
    });

    const usersChange = previousActiveUsers > 0
      ? ((activeUsers - previousActiveUsers) / previousActiveUsers) * 100
      : 0;

    // Hotels charged their own rate right now (same rule as Finance).
    const customRates = (await Commission.distinct('hotel', {
      isActive: true, scope: 'hotel', hotel: { $ne: null },
      $and: [
        { $or: [{ validFrom: null }, { validFrom: { $exists: false } }, { validFrom: { $lte: now } }] },
        { $or: [{ validUntil: null }, { validUntil: { $exists: false } }, { validUntil: { $gte: now } }] },
      ],
    })).length;

    // Get pending hotels
    const pendingHotels = await Hotel.countDocuments({ status: 'pending' });

    // Get pending reviews
    const pendingReviews = await Review.countDocuments({ moderationStatus: 'pending' });

    const metrics = {
      period: { key: period in PERIODS ? period : '7d', start: startDate.toISOString(), end: now.toISOString(), timezone: 'Asia/Kathmandu' },
      series: series.map(({ revenuePaisa, commissionPaisa, ...rest }) => ({ ...rest, revenue: fromPaisa(revenuePaisa), commission: fromPaisa(commissionPaisa) })),
      // What guests paid hotels for bookings made through StayHaven (not StayHaven's income).
      revenue: {
        value: fromPaisa(currentGross),
        bookings: currentBookings.length,
        // No paid bookings in the previous period: there is nothing to compare with.
        hasPrevious: previousGross > 0,
        change: parseFloat(revenueChange.toFixed(1)),
        trend: revenueChange >= 0 ? 'up' : 'down',
        currency: 'NPR'
      },
      commission: {
        value: fromPaisa(currentCommission),
        change: parseFloat(commissionChange.toFixed(1)),
        hasPrevious: previousCommission > 0,
        trend: commissionChange >= 0 ? 'up' : 'down',
        averageRate: pricer.rate,
        platformRate: pricer.rate,
        effectiveRate,
        hotelsWithOwnRate: customRates,
        currency: 'NPR'
      },
      activeUsers: {
        value: activeUsers,
        change: parseFloat(usersChange.toFixed(1)),
        hasPrevious: previousActiveUsers > 0,
        trend: usersChange >= 0 ? 'up' : 'down',
        description: 'Signed in or booked'
      },
      pendingApprovals: {
        hotels: pendingHotels,
        reviews: pendingReviews,
        description: 'Requires moderation'
      }
    };

    res.json({
      success: true,
      data: metrics,
    });
  } catch (error) {
    console.error('Error fetching dashboard metrics:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch dashboard metrics',
      error: error.message,
    });
  }
};

/**
 * @desc    Get recent bookings for dashboard
 * @route   GET /api/v1/superadmin/dashboard/recent-bookings
 * @access  Super Admin
 */
export const getRecentBookings = async (req, res) => {
  try {
    const { limit } = parsePaging(req.query, { defaultLimit: 10, maxLimit: 50 });

    const [bookings, pricer] = await Promise.all([
      Booking.find()
        .populate('hotel', 'name')
        .populate('user', 'fullname email profilePicture')
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean(),
      commissionPricer(),
    ]);

    // Payment status label/colour; a cancelled booking is shown as cancelled
    // whatever its payment state.
    const paymentLabel = (booking) => {
      if (booking.status === 'Cancelled') return ['Cancelled', 'error'];
      switch (booking.paymentStatus) {
        case 'paid': return ['Paid', 'success'];
        case 'unpaid':
        case 'pending': return ['Unpaid', 'warning'];
        case 'partial': return ['Partially paid', 'warning'];
        case 'refunded': return ['Refunded', 'neutral'];
        case 'failed': return ['Failed', 'error'];
        default: return [booking.paymentStatus || 'Unknown', 'neutral'];
      }
    };

    const formattedBookings = bookings.map(booking => {
      const guestName = booking.user?.fullname || booking.guestInfo?.name || 'Guest';
      const guestEmail = booking.user?.email || booking.guestInfo?.email || 'N/A';
      const commission = fromPaisa(pricer.line(booking).commissionPaisa);
      const [status, statusType] = paymentLabel(booking);

      return {
        guest: guestName,
        email: guestEmail,
        avatar: booking.user?.profilePicture || null,
        hotel: booking.hotel?.name || 'Unknown Hotel',
        date: booking.createdAt,
        amount: booking.totalAmount,
        commission: commission,
        currency: booking.currency || 'NPR',
        status,
        statusType
      };
    });

    res.json({
      success: true,
      data: formattedBookings,
    });
  } catch (error) {
    console.error('Error fetching recent bookings:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch recent bookings',
      error: error.message,
    });
  }
};

/**
 * @desc    Get recent platform activity
 * @route   GET /api/v1/superadmin/dashboard/activity
 * @access  Super Admin
 */
export const getRecentActivity = async (req, res) => {
  try {
    const { limit } = parsePaging(req.query, { defaultLimit: 10, maxLimit: 50 });
    const half = Math.max(1, Math.ceil(limit / 2));

    // Get recent bookings
    const recentBookings = await Booking.find({ status: 'Confirmed' })
      .populate('hotel', 'name')
      .populate('user', 'fullname')
      .sort({ createdAt: -1 })
      .limit(half)
      .lean();

    // Get recently added hotels
    const recentHotels = await Hotel.find({ status: 'pending' })
      .sort({ createdAt: -1 })
      .limit(half)
      .lean();

    const activities = [];

    // Add booking activities
    recentBookings.forEach(booking => {
      const timeDiff = Date.now() - new Date(booking.createdAt).getTime();
      const minutesAgo = Math.floor(timeDiff / 60000);
      const timeStr = minutesAgo < 60
        ? `${minutesAgo} min ago`
        : minutesAgo < 1440
          ? `${Math.floor(minutesAgo / 60)} hour${Math.floor(minutesAgo / 60) === 1 ? "" : "s"} ago`
          : `${Math.floor(minutesAgo / 1440)} day${Math.floor(minutesAgo / 1440) === 1 ? "" : "s"} ago`;

      activities.push({
        time: timeStr,
        action: 'New booking confirmed',
        detail: `${booking.user?.fullname || 'Guest'} booked at ${booking.hotel?.name || 'Unknown Hotel'}`,
        badge: 'Booking',
        status: 'success',
        timestamp: booking.createdAt
      });
    });

    // Add hotel activities
    recentHotels.forEach(hotel => {
      const timeDiff = Date.now() - new Date(hotel.createdAt).getTime();
      const minutesAgo = Math.floor(timeDiff / 60000);
      const timeStr = minutesAgo < 60
        ? `${minutesAgo} min ago`
        : minutesAgo < 1440
          ? `${Math.floor(minutesAgo / 60)} hour${Math.floor(minutesAgo / 60) === 1 ? "" : "s"} ago`
          : `${Math.floor(minutesAgo / 1440)} day${Math.floor(minutesAgo / 1440) === 1 ? "" : "s"} ago`;

      activities.push({
        time: timeStr,
        action: 'Hotel registered',
        detail: `${hotel.name} submitted verification documents`,
        badge: 'Hotel',
        status: 'warning',
        timestamp: hotel.createdAt
      });
    });

    // Sort by timestamp
    activities.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    res.json({
      success: true,
      data: activities.slice(0, limit),
    });
  } catch (error) {
    console.error('Error fetching activity feed:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch activity feed',
      error: error.message,
    });
  }
};

/**
 * @desc    Get revenue analytics with time series data
 * @route   GET /api/v1/superadmin/dashboard/revenue
 * @access  Super Admin
 */
export const getRevenueAnalytics = async (req, res) => {
  try {
    const { period = '7d' } = req.query;

    const now = new Date();
    let startDate = new Date();
    let previousStartDate = new Date();
    let dataPoints = 7;

    switch (period) {
      case '24h':
        startDate.setHours(now.getHours() - 24);
        previousStartDate.setHours(now.getHours() - 48);
        dataPoints = 24;
        break;
      case '7d':
        startDate.setDate(now.getDate() - 7);
        previousStartDate.setDate(now.getDate() - 14);
        dataPoints = 7;
        break;
      case '30d':
        startDate.setDate(now.getDate() - 30);
        previousStartDate.setDate(now.getDate() - 60);
        dataPoints = 30;
        break;
      case '90d':
        startDate.setDate(now.getDate() - 90);
        previousStartDate.setDate(now.getDate() - 180);
        dataPoints = 90;
        break;
      default:
        startDate.setDate(now.getDate() - 7);
        previousStartDate.setDate(now.getDate() - 14);
        dataPoints = 7;
    }

    const statusFilter = { status: { $in: ['Confirmed', 'Checked-In', 'Checked-Out'] }, paymentStatus: 'paid' };
    const [bookings, previousBookings, pricer] = await Promise.all([
      Booking.find({ createdAt: { $gte: startDate, $lte: now }, ...statusFilter }).select(`${COMMISSION_BOOKING_FIELDS} createdAt`).lean(),
      Booking.find({ createdAt: { $gte: previousStartDate, $lt: startDate }, ...statusFilter }).select('totalAmount').lean(),
      commissionPricer(now),
    ]);

    // Net sales and StayHaven's commission (integer paisa, room price of StayHaven bookings only)
    const netSalesPaisa = sumPaisa(bookings, (b) => b.totalAmount);
    const netSales = fromPaisa(netSalesPaisa);
    const platformFee = fromPaisa(pricer.totals(bookings).commission);
    const previousSales = fromPaisa(sumPaisa(previousBookings, (b) => b.totalAmount));
    const growthRate = previousSales > 0
      ? ((netSales - previousSales) / previousSales) * 100
      : 0;

    // Evenly sized buckets across the period (hourly for 24h, daily otherwise)
    // so the dashboard can draw a revenue trend line from real bookings.
    const bucketMs = (now.getTime() - startDate.getTime()) / dataPoints;
    const bucketPaisa = new Array(dataPoints).fill(0);
    for (const b of bookings) {
      const idx = Math.min(dataPoints - 1, Math.max(0, Math.floor((new Date(b.createdAt).getTime() - startDate.getTime()) / bucketMs)));
      bucketPaisa[idx] += sumPaisa([b], (x) => x.totalAmount);
    }
    const series = bucketPaisa.map((paisa, i) => ({
      start: new Date(startDate.getTime() + i * bucketMs).toISOString(),
      revenue: fromPaisa(paisa),
    }));

    res.json({
      success: true,
      data: {
        netSales,
        growthRate: parseFloat(growthRate.toFixed(1)),
        platformFee: platformFee,
        currency: 'NPR',
        period: period,
        series,
      },
    });
  } catch (error) {
    console.error('Error fetching revenue analytics:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch revenue analytics',
      error: error.message,
    });
  }
};

/**
 * @desc    Get commission breakdown by hotel type
 * @route   GET /api/v1/superadmin/dashboard/commission-breakdown
 * @access  Super Admin
 */
export const getCommissionBreakdown = async (req, res) => {
  try {
    // Get all hotels with their categories
    const hotels = await Hotel.find({ status: { $in: ['active', 'approved'] } })
      .select('category name')
      .lean();

    const categories = ['Luxury Hotels', 'Boutique Hotels', 'Resort Hotels', 'Budget Hotels'];
    const categoryMapping = {
      'Hotel': 'Luxury Hotels',
      'Resort': 'Resort Hotels',
      'Boutique': 'Boutique Hotels',
      'Budget': 'Budget Hotels'
    };

    const breakdown = await Promise.all(categories.map(async (category) => {
      // Map category to hotel types
      const hotelCategory = Object.keys(categoryMapping).find(key => categoryMapping[key] === category) || 'Hotel';

      const categoryHotels = hotels.filter(h => h.category === hotelCategory);
      const totalCategoryHotels = await Hotel.countDocuments({ category: hotelCategory });

      // Calculate percentage based on total hotels in that category
      const percentage = totalCategoryHotels > 0
        ? Math.min(100, Math.round((categoryHotels.length / totalCategoryHotels) * 100))
        : 0;

      // Commission rates by category
      const rates = {
        'Luxury Hotels': 15,
        'Boutique Hotels': 12,
        'Resort Hotels': 10,
        'Budget Hotels': 8
      };

      return {
        type: category,
        percentage: percentage || 25, // Default if no data
        rate: `${rates[category]}%`
      };
    }));

    res.json({
      success: true,
      data: breakdown,
    });
  } catch (error) {
    console.error('Error fetching commission breakdown:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch commission breakdown',
      error: error.message,
    });
  }
};

/**
 * @desc    Get pending actions requiring attention
 * @route   GET /api/v1/superadmin/dashboard/pending-actions
 * @access  Super Admin
 */
export const getPendingActions = async (req, res) => {
  try {
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const [pendingHotels, pendingReviews, payouts, billsToCheck, overdueBills, membershipTransfers] = await Promise.all([
      Hotel.countDocuments({ status: 'pending' }),
      Review.countDocuments({ moderationStatus: 'pending' }),
      // Same rule as Finance → Payouts: payouts not yet paid out.
      Payout.countDocuments({ status: { $in: ['pending', 'scheduled', 'processing'] } }),
      HotelBill.countDocuments({ status: 'payment_submitted' }),
      HotelBill.countDocuments({ status: 'due', dueAt: { $lt: new Date() } }),
      MembershipPurchase.countDocuments({ status: { $in: ['awaiting_verification', 'review'] } }),
    ]);

    // Each action says where to go to deal with it; empty ones are left out
    // except the first three, which always show so the panel isn't blank.
    const actions = [
      { type: 'hotel', count: pendingHotels, text: `${plural(pendingHotels, 'hotel', 'hotels')} awaiting verification`, severity: pendingHotels ? 'warning' : 'info', link: '/hotelmanagement' },
      { type: 'review', count: pendingReviews, text: `${plural(pendingReviews, 'guest review', 'guest reviews')} to moderate`, severity: 'info', link: '/reviews' },
      { type: 'payout', count: payouts, text: `${plural(payouts, 'hotel payout', 'hotel payouts')} to process`, severity: payouts ? 'danger' : 'info', link: '/finance' },
      { type: 'hotel-bill', count: billsToCheck, text: `${plural(billsToCheck, 'hotel bill payment', 'hotel bill payments')} to check`, severity: 'warning', link: '/hotel-billing' },
      { type: 'hotel-bill-overdue', count: overdueBills, text: `${plural(overdueBills, 'hotel bill', 'hotel bills')} overdue`, severity: 'danger', link: '/hotel-billing' },
      { type: 'membership', count: membershipTransfers, text: `${plural(membershipTransfers, 'membership payment', 'membership payments')} to approve`, severity: 'warning', link: '/member-management' },
    ].filter((a, i) => i < 3 || a.count > 0);

    res.json({
      success: true,
      data: actions,
    });
  } catch (error) {
    console.error('Error fetching pending actions:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch pending actions',
      error: error.message,
    });
  }
};
