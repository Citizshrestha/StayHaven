import { User } from '../models/user.schema.js';
import { createNotificationInternal } from '../controllers/notificationController.js';

/** Tell the hotel's owner and hotel admins about a change StayHaven made. */
export const notifyHotelTeam = async (hotel, { senderId, title, message }) => {
  try {
    const people = await User.find({
      $or: [{ _id: hotel.owner }, { assignedProperties: hotel._id }],
      isActive: { $ne: false },
      deletedAt: null,
    }).select('_id role companyRole').populate('role', 'name').lean();
    const team = people.filter((u) => String(u._id) === String(hotel.owner)
      || ['hoteladmin', 'owner'].includes(u.role?.name || u.companyRole));
    await Promise.all(team
      .filter((u) => String(u._id) !== String(senderId))
      .map((u) => createNotificationInternal({
        userId: u._id,
        senderId,
        type: 'system',
        title,
        message,
        priority: 'medium',
        actionUrl: '/hoteladmin-dashboard#listing',
        payload: { hotelId: String(hotel._id), hotelName: hotel.name },
      })));
  } catch (err) {
    console.error('[HotelListing] could not notify the hotel team:', err?.message || err);
  }
};
