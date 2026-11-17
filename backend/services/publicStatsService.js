import { Hotel } from "../models/hotel.schema.js";
import { Booking } from "../models/booking.schema.js";
import { Review } from "../models/review.model.js";

// Public figures shown on the website (hotel counts, guests, rating). They are
// computed from the database, never typed in, and cached briefly because the
// home page asks for them on every visit.
const CACHE_TTL_MS = 5 * 60 * 1000;
let cache = { at: 0, value: null, pending: null };

export const clearPublicStatsCache = () => {
  cache = { at: 0, value: null, pending: null };
};

const PUBLIC_HOTEL_FILTER = { status: "approved", isActive: true };

const cleanLabel = (value) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

// Groups hotels by a text field, case-insensitively, keeping the most common
// spelling as the label and the best-rated hotel's first photo as the image.
const groupHotels = (hotels, pick) => {
  const groups = new Map();
  for (const hotel of hotels) {
    const label = cleanLabel(pick(hotel));
    if (!label) continue;
    const key = label.toLowerCase();
    const group = groups.get(key) || { labels: new Map(), count: 0, image: "", imageRating: -1 };
    group.labels.set(label, (group.labels.get(label) || 0) + 1);
    group.count += 1;
    const image = Array.isArray(hotel.images) ? hotel.images.find((x) => typeof x === "string" && x.trim()) : "";
    const rating = Number(hotel.rating) || 0;
    if (image && rating > group.imageRating) {
      group.image = image;
      group.imageRating = rating;
    }
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((g) => ({
      name: [...g.labels.entries()].sort((a, b) => b[1] - a[1])[0][0],
      count: g.count,
      image: g.image || null,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
};

const computeStats = async () => {
  const hotels = await Hotel.find(PUBLIC_HOTEL_FILTER)
    .select("_id location.city category images rating")
    .lean();
  const hotelIds = hotels.map((h) => h._id);

  const [guestAgg, reviewAgg] = await Promise.all([
    hotelIds.length
      ? Booking.aggregate([
          { $match: { hotel: { $in: hotelIds }, status: "Checked-Out" } },
          {
            $group: {
              _id: {
                $ifNull: [
                  { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ["$guestInfo.email", ""] } }, 0] }, { $toLower: "$guestInfo.email" }, null] },
                  { $toString: "$user" },
                ],
              },
            },
          },
          { $match: { _id: { $nin: [null, ""] } } },
          { $count: "guests" },
        ])
      : [],
    hotelIds.length
      ? Review.aggregate([
          { $match: { hotel: { $in: hotelIds }, moderationStatus: "approved" } },
          { $group: { _id: null, average: { $avg: "$rating" }, count: { $sum: 1 } } },
        ])
      : [],
  ]);

  const cities = groupHotels(hotels, (h) => h.location?.city);
  const categories = groupHotels(hotels, (h) => h.category);
  const reviewCount = reviewAgg[0]?.count || 0;

  return {
    hotels: hotels.length,
    cities,
    cityCount: cities.length,
    categories,
    guests: guestAgg[0]?.guests || 0,
    reviews: {
      count: reviewCount,
      average: reviewCount ? Math.round(reviewAgg[0].average * 10) / 10 : null,
    },
    generatedAt: new Date().toISOString(),
  };
};

export const getPublicStats = async () => {
  const now = Date.now();
  if (cache.value && now - cache.at < CACHE_TTL_MS) return cache.value;
  // One computation at a time; concurrent requests share it.
  if (!cache.pending) {
    cache.pending = computeStats()
      .then((value) => {
        cache = { at: Date.now(), value, pending: null };
        return value;
      })
      .catch((err) => {
        cache.pending = null;
        throw err;
      });
  }
  return cache.pending;
};

/** Number of public hotels per city, keyed by lower-cased city name. */
export const getHotelCountsByCity = async () => {
  const stats = await getPublicStats();
  return new Map(stats.cities.map((c) => [c.name.toLowerCase(), c.count]));
};
