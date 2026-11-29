import 'dotenv/config';
import mongoose from 'mongoose';
import dns from 'dns';
import connectDB from '../config/db.js';
import { HeroBanner } from '../models/HeroBanner.model.js';
import { Destination } from '../models/Destination.model.js';
import { Offer } from '../models/Offer.model.js';
import { Membership } from '../models/Membership.model.js';
import { AboutContent } from '../models/AboutContent.model.js';
import { FooterContent } from '../models/FooterContent.model.js';
import { SiteSettings } from '../models/SiteSettings.model.js';
import { FeaturedHotel } from '../models/FeaturedHotel.model.js';
import { Hotel } from '../models/hotel.schema.js';

dns.setServers(['8.8.8.8', '8.8.4.4', '1.1.1.1']);

/* ─── Seed data ─────────────────────────────────────────────────────── */

const heroBanners = [
  {
    title: 'Discover Nepal\'s Finest Hotels',
    subtitle: 'From the peaks of the Himalayas to the heart of Kathmandu — experience hospitality like never before.',
    eyebrowText: 'Welcome to StayHaven',
    ctaText: 'Explore Hotels',
    ctaLink: '/hotels',
    backgroundImage: 'https://images.unsplash.com/photo-1571003123894-1f0594d2b5d9?w=1920&q=80',
    displayOrder: 0,
    status: 'published',
    isActive: true,
  },
  {
    title: 'Your Perfect Mountain Retreat Awaits',
    subtitle: 'Book luxury stays with breathtaking Himalayan views, world-class amenities, and unbeatable service.',
    eyebrowText: 'Premium Experience',
    ctaText: 'Browse Destinations',
    ctaLink: '/destinations',
    backgroundImage: 'https://images.unsplash.com/photo-1566073771259-6a8506099945?w=1920&q=80',
    displayOrder: 1,
    status: 'published',
    isActive: true,
  },
];

const destinations = [
  {
    name: 'Kathmandu',
    province: 'Bagmati Province',
    type: 'cultural',
    description: 'The cultural capital of Nepal, rich with ancient temples, bustling bazaars, and a vibrant food scene.',
    images: [
      'https://images.unsplash.com/photo-1605640840605-14ac1855827b?w=800&q=75',
      'https://images.unsplash.com/photo-1533130061792-64b345e4a833?w=800&q=75',
    ],
    bestTime: 'Oct – Apr',
    weather: 'Mild, 10°C – 25°C',
    hotelsCount: 48,
    activities: ['Temple tours', 'Thamel nightlife', 'Patan Museum', 'Cooking classes'],
    isPopular: true,
    displayOrder: 0,
    status: 'published',
    isActive: true,
  },
  {
    name: 'Pokhara',
    province: 'Gandaki Province',
    type: 'adventure',
    description: 'Gateway to the Annapurna circuit, Pokhara offers pristine lakes, stunning Himalayan panoramas, and endless adventure.',
    images: [
      'https://images.unsplash.com/photo-1544735716-392fe2489ffa?w=800&q=75',
      'https://images.unsplash.com/photo-1558618666-fcd25c85cd64?w=800&q=75',
    ],
    bestTime: 'Sep – Nov',
    weather: 'Warm, 15°C – 28°C',
    hotelsCount: 36,
    activities: ['Paragliding', 'Phewa Lake boating', 'Trekking', 'Zip-lining'],
    isPopular: true,
    displayOrder: 1,
    status: 'published',
    isActive: true,
  },
  {
    name: 'Lumbini',
    province: 'Lumbini Province',
    type: 'spiritual',
    description: 'The birthplace of Lord Buddha, Lumbini is a UNESCO World Heritage Site that draws pilgrims from across the globe.',
    images: [
      'https://images.unsplash.com/photo-1518509562904-e7ef99cdcc86?w=800&q=75',
    ],
    bestTime: 'Nov – Feb',
    weather: 'Warm, 18°C – 30°C',
    hotelsCount: 14,
    activities: ['Maya Devi Temple', 'Monastery tours', 'Meditation retreats'],
    isPopular: false,
    displayOrder: 2,
    status: 'published',
    isActive: true,
  },
];

const now = new Date();
const offers = [
  {
    title: 'Early Bird Summer Sale',
    description: 'Book your summer holiday before June 15 and save big on select 4 & 5-star properties across Nepal.',
    image: 'https://images.unsplash.com/photo-1520250497591-112f2f40a3f4?w=800&q=75',
    discountPercent: 25,
    code: 'SUMMER25',
    applicableTo: 'rooms',
    validFrom: new Date(now.getFullYear(), now.getMonth(), 1),
    validUntil: new Date(now.getFullYear(), now.getMonth() + 3, 30),
    displayOrder: 0,
    status: 'published',
    isActive: true,
  },
  {
    title: 'Dinner for Two — On Us',
    description: 'Enjoy a complimentary candlelight dinner at any of our partner restaurants when you book a 3-night stay.',
    image: 'https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=800&q=75',
    discountFlat: 3000,
    code: 'DINE2024',
    applicableTo: 'food',
    validFrom: now,
    validUntil: new Date(now.getFullYear(), now.getMonth() + 2, 0),
    displayOrder: 1,
    status: 'published',
    isActive: true,
  },
  {
    title: 'Weekend Escape Package',
    description: 'Last-minute weekend deal: check in Friday, check out Sunday — get 15% off plus complimentary breakfast.',
    image: 'https://images.unsplash.com/photo-1611892440504-42a792e24d32?w=800&q=75',
    discountPercent: 15,
    code: 'WEEKEND15',
    applicableTo: 'all',
    validFrom: now,
    validUntil: new Date(now.getFullYear(), now.getMonth() + 1, 15),
    displayOrder: 2,
    status: 'published',
    isActive: true,
  },
];

const memberships = [
  {
    tierName: 'Silver Member',
    price: 2999,
    billingCycle: 'yearly',
    description: 'Perfect for occasional travellers who want to start enjoying exclusive member perks.',
    features: [
      '5% discount on all room bookings',
      'Early check-in (subject to availability)',
      'Access to member-only flash deals',
    ],
    highlightFeature: 'Member-only deals',
    color: '#6B7280',
    isPopular: false,
    displayOrder: 0,
    status: 'published',
    isActive: true,
  },
  {
    tierName: 'Gold Member',
    price: 5999,
    billingCycle: 'yearly',
    description: 'Our most popular plan — ideal for frequent travellers seeking premium benefits and savings.',
    features: [
      '15% discount on all room bookings',
      'Complimentary breakfast (1 guest)',
      'Late check-out up to 2 PM',
      'Priority customer support',
      'Free room upgrade (when available)',
      'Access to exclusive Gold events',
    ],
    highlightFeature: 'Free room upgrades',
    color: '#F59E0B',
    isPopular: true,
    displayOrder: 1,
    status: 'published',
    isActive: true,
  },
  {
    tierName: 'Platinum Member',
    price: 11999,
    billingCycle: 'yearly',
    description: 'The ultimate experience for luxury travellers who demand nothing but the best.',
    features: [
      '25% discount on all bookings',
      'Complimentary breakfast (up to 2 guests)',
      'Guaranteed late check-out until 4 PM',
      'Dedicated personal concierge',
      'Free airport transfers',
      'Annual complimentary night (3-star+)',
      'Exclusive lounge access',
      'Priority reservation guarantee',
    ],
    highlightFeature: 'Personal concierge',
    color: '#7C3AED',
    isPopular: false,
    displayOrder: 2,
    status: 'published',
    isActive: true,
  },
];

const aboutContent = {
  // Left blank on purpose: write the real story in Content Management → About.
  companyStory: '',
  mission: 'To connect travellers with the finest hotels across Nepal, delivering seamless booking experiences and memorable stays that celebrate local culture and world-class service.',
  vision: 'A Nepal where every traveller finds their perfect haven — from mountaintop retreats to city sanctuaries.',
  stats: [], // the About page shows live counts instead
  teamMembers: [], // add real people (with their consent) in Content Management
  testimonials: [], // real guest reviews are shown instead,
  status: 'published',
  isActive: true,
};

const footerContent = {
  quickLinks: [
    { label: 'Home', href: '/' },
    { label: 'Hotels', href: '/hotels' },
    { label: 'Destinations', href: '/destinations' },
    { label: 'Offers', href: '/offers' },
    { label: 'Membership', href: '/membership' },
    { label: 'About Us', href: '/about' },
    { label: 'Contact', href: '/contact' },
  ],
  exploreLinks: [
    { label: 'Kathmandu Hotels', href: '/hotels?city=kathmandu' },
    { label: 'Pokhara Hotels', href: '/hotels?city=pokhara' },
    { label: 'Chitwan Resorts', href: '/hotels?city=chitwan' },
    { label: 'Lumbini Retreats', href: '/hotels?city=lumbini' },
    { label: 'Mustang Lodges', href: '/hotels?city=mustang' },
  ],
  contactInfo: [
    {
      address: 'Thamel, Kathmandu 44600, Nepal',
      phone: '+977 01-2136 567',
      email: 'support@stayhaven.com.np',
    },
  ],
  socialLinks: [
    { platform: 'Facebook', url: 'https://facebook.com/stayhaven' },
    { platform: 'Instagram', url: 'https://instagram.com/stayhaven' },
    { platform: 'Twitter', url: 'https://twitter.com/stayhaven' },
  ],
  copyrightText: `© ${new Date().getFullYear()} StayHaven. All rights reserved.`,
  status: 'published',
  isActive: true,
};

const siteSettings = {
  // No made-up figures: the home page shows live hotel and review counts
  // when trustBadges is empty. Superadmin can add badges in Content Management.
  secureBooking: true,
  trustBadges: [],
  status: 'published',
  isActive: true,
};

/* ─── Helpers ───────────────────────────────────────────────────────── */
async function seedCollection(Model, docs, label) {
  try {
    const existing = await Model.countDocuments();
    if (existing > 0) {
      console.log(`  ⏭  ${label}: already has ${existing} document(s) — skipping`);
      return;
    }
    await Model.insertMany(docs, { ordered: false });
    console.log(`  ✅ ${label}: seeded ${docs.length} document(s)`);
  } catch (err) {
    if (err.code === 11000) {
      console.log(`  ⚠️  ${label}: duplicate key — some documents may have been skipped`);
    } else {
      console.error(`  ❌ ${label}: ${err.message}`);
    }
  }
}

async function seedSingleton(Model, doc, label) {
  try {
    const existing = await Model.countDocuments();
    if (existing > 0) {
      console.log(`  ⏭  ${label}: already exists — skipping`);
      return;
    }
    await Model.create(doc);
    console.log(`  ✅ ${label}: created`);
  } catch (err) {
    console.error(`  ❌ ${label}: ${err.message}`);
  }
}

async function seedFeaturedHotels() {
  const label = 'FeaturedHotels';
  try {
    const existing = await FeaturedHotel.countDocuments();
    if (existing > 0) {
      console.log(`  ⏭  ${label}: already has ${existing} document(s) — skipping`);
      return;
    }

    const approvedHotels = await Hotel.find({ status: 'approved', isActive: true })
      .select('_id')
      .sort({ rating: -1, createdAt: -1 })
      .limit(6)
      .lean();

    if (approvedHotels.length === 0) {
      console.log(`  ⚠️  ${label}: no approved hotels found — skipping`);
      return;
    }

    const docs = approvedHotels.map((hotel, idx) => ({
      hotelId: hotel._id,
      displayOrder: idx,
      badge: idx === 0 ? 'Top Pick' : idx === 1 ? 'Popular' : null,
      status: 'published',
      isActive: true,
    }));

    await FeaturedHotel.insertMany(docs, { ordered: false });
    console.log(`  ✅ ${label}: seeded ${docs.length} document(s) from approved hotels`);
  } catch (err) {
    if (err.code === 11000) {
      console.log(`  ⚠️  ${label}: duplicate key — some documents may have been skipped`);
    } else {
      console.error(`  ❌ ${label}: ${err.message}`);
    }
  }
}

/* ─── Main ──────────────────────────────────────────────────────────── */
(async () => {
  console.log('\n🌱  StayHaven content seed script starting…\n');

  const connected = await connectDB();
  if (!connected) {
    console.error('❌  Could not connect to MongoDB. Check MONGODB_URI in .env');
    process.exit(1);
  }

  await seedCollection(HeroBanner, heroBanners, 'HeroBanners');
  await seedCollection(Destination, destinations, 'Destinations');
  await seedCollection(Offer, offers, 'Offers');
  await seedCollection(Membership, memberships, 'Memberships');
  await seedSingleton(AboutContent, aboutContent, 'AboutContent');
  await seedSingleton(FooterContent, footerContent, 'FooterContent');
  await seedSingleton(SiteSettings, siteSettings, 'SiteSettings');
  await seedFeaturedHotels();

  console.log('\n✨  Seed complete!\n');
  await mongoose.disconnect();
  process.exit(0);
})();
