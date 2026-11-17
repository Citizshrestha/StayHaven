/**
 * Seed data for a realistic StayHaven demo across Nepal.
 *
 * Everything here is fictional: hotel, company and person names are invented,
 * e-mail addresses use the reserved example.com / stayhaven.test domains and
 * phone numbers follow the Nepali mobile format without belonging to anyone.
 * Prices are in NPR at levels typical for each city and star rating.
 */

// One password for every seeded account, so the demo is easy to sign in to.
// It passes the app's password policy. Seeding refuses production databases.
export const DEMO_PASSWORD = "Stayhaven@2026";

// ─────────────────────────────────────────────────────────────
// Companies, hotels, rooms
// ─────────────────────────────────────────────────────────────

export const COMPANIES = [
  {
    key: "himalayan",
    name: "Himalayan Hospitality Group",
    legalName: "Himalayan Hospitality Group Pvt. Ltd.",
    type: "hotel_chain",
    description: "Family-run group operating heritage hotels in the Kathmandu Valley since 2009.",
    phone: "+977-1-4412345",
    email: "info@himalayan-hospitality.example.com",
    address: { street: "Tridevi Marg, Thamel", city: "Kathmandu", state: "Bagmati", country: "Nepal", postalCode: "44600" },
    taxId: "PAN-601234567",
    owner: { fullname: "Rajendra Shrestha", email: "owner.himalayan@stayhaven.test", phone: "9851012345" },
  },
  {
    key: "phewa",
    name: "Phewa Lakeside Retreats",
    legalName: "Phewa Lakeside Retreats Pvt. Ltd.",
    type: "resort",
    description: "Lakeside resort and guest house operator in Pokhara.",
    phone: "+977-61-465432",
    email: "stay@phewa-retreats.example.com",
    address: { street: "Lakeside Road, Baidam", city: "Pokhara", state: "Gandaki", country: "Nepal", postalCode: "33700" },
    taxId: "PAN-602345678",
    owner: { fullname: "Sabina Gurung", email: "owner.phewa@stayhaven.test", phone: "9856023456" },
  },
  {
    key: "terai",
    name: "Terai Wild Resorts",
    legalName: "Terai Wild Resorts Pvt. Ltd.",
    type: "resort",
    description: "Jungle lodges on the edge of Chitwan National Park.",
    phone: "+977-56-580123",
    email: "hello@terai-wild.example.com",
    address: { street: "Sauraha Chowk", city: "Chitwan", state: "Bagmati", country: "Nepal", postalCode: "44204" },
    taxId: "PAN-603456789",
    owner: { fullname: "Bikash Chaudhary", email: "owner.terai@stayhaven.test", phone: "9855034567" },
  },
  {
    key: "lumbini",
    name: "Lumbini Peace Stays",
    legalName: "Lumbini Peace Stays",
    type: "hostel",
    description: "Small guest house near the Lumbini monastic zone. Awaiting platform approval.",
    phone: "+977-71-404321",
    email: "namaste@lumbini-peace.example.com",
    address: { street: "Buddha Marg", city: "Lumbini", state: "Lumbini", country: "Nepal", postalCode: "32914" },
    taxId: "PAN-604567890",
    owner: { fullname: "Tenzin Lama", email: "owner.lumbini@stayhaven.test", phone: "9857045678" },
  },
];

// Photos bundled with the website (frontend/public), so the demo never depends
// on an outside image host. Paths are relative to the site.
const PHOTO = {
  lobby: "/images/hotel-1.jpg", poolSunset: "/images/hotel-2.jpg", bedroom: "/images/hotel-3.jpg",
  rooftopBar: "/images/hotel-4.jpg", indoorPool: "/images/hotel-5.jpg", restaurant: "/images/hotel-6.jpg",
  lakeVilla: "/images/insp-beachfront.jpg", reception: "/images/panel-managers.jpg", arrival: "/images/panel-travelers.jpg",
  ktmDurbar: "/source/Kathmandu/KathmanduDurbarSquare.jpg", boudha: "/source/Kathmandu/BoudhanathStupa.jpg",
  pashupati: "/source/Kathmandu/Pashupatinath.jpg",
  nagarkot: "/source/Nagarkot/Nagarkot%20and%20Changu%20Narayan%20Hiking%20Tour%20from%20Kathmandu.jpg",
  phewa: "/source/Pokhara/PhewaLake.jpg", sarangkot: "/source/Pokhara/Sarangkot.jpg",
  peacePagoda: "/source/Pokhara/WorldPeacePagoda.jpg", devisFall: "/source/Pokhara/Devi%27sFall.jpg",
  chitwan: "/source/Chitwan/Chitwannationalpark.jpg", elephants: "/source/Chitwan/ElephantBreeding.jpg",
  rapti: "/source/Chitwan/RaptiRiver.jpg", tharu: "/source/Chitwan/TharuCulturalDance.jpg",
  mayaDevi: "/source/Lumbini/MayaDeviTemple.jpg", lumbiniGarden: "/source/Lumbini/LumbiniSacredGarden.jpg",
  ashoka: "/source/Lumbini/AshokaPillar.jpg",
};
export const SITE_PHOTOS = PHOTO;

const KTM_IMAGES = [PHOTO.lobby, PHOTO.rooftopBar, PHOTO.bedroom, PHOTO.ktmDurbar];
const NAGARKOT_IMAGES = [PHOTO.poolSunset, PHOTO.bedroom, PHOTO.restaurant, PHOTO.nagarkot];
const PHEWA_IMAGES = [PHOTO.lakeVilla, PHOTO.bedroom, PHOTO.indoorPool, PHOTO.phewa];
const SARANGKOT_IMAGES = [PHOTO.poolSunset, PHOTO.lobby, PHOTO.sarangkot];
const CHITWAN_IMAGES = [PHOTO.indoorPool, PHOTO.restaurant, PHOTO.bedroom, PHOTO.chitwan];
const LUMBINI_IMAGES = [PHOTO.restaurant, PHOTO.lobby, PHOTO.mayaDevi];



/**
 * `rooms` lists room groups: [count, type, name, price, bedType, maxGuests, imageSet, floorStart].
 * `staff` lists the extra staff each hotel gets on top of its hotel admin.
 */
export const HOTELS = [
  {
    key: "thamel",
    company: "himalayan",
    slug: "thamel",
    name: "Thamel Heritage Hotel",
    category: "Hotel",
    starRating: 4,
    status: "approved",
    featured: true,
    city: "Kathmandu",
    address: "Chaksibari Marg, Thamel, Kathmandu",
    coordinates: { latitude: 27.7154, longitude: 85.3123 },
    description:
      "A restored Newari townhouse in the quiet north end of Thamel, five minutes on foot from Garden of Dreams. Carved wooden windows, a rooftop terrace facing Swayambhunath and a kitchen known for Newari and Thakali sets.",
    amenities: ["Free Wi-Fi", "Rooftop restaurant", "Airport pickup", "24-hour front desk", "Laundry", "Tour desk", "Parking"],
    phone: "+977-1-4412346",
    email: "frontdesk.thamel@himalayan-hospitality.example.com",
    images: KTM_IMAGES,
    bank: { accountName: "Himalayan Hospitality Group Pvt. Ltd.", bankName: "Nabil Bank", accountNumber: "0101017501234", branch: "Thamel" },
    serviceChargeRate: 10,
    rooms: [
      [5, "Standard Queen", "Standard Queen", 5500, "Queen", 2, "standard", 1],
      [4, "Deluxe King", "Deluxe King with City View", 8500, "King", 2, "deluxe", 2],
      [2, "Standard Twin", "Standard Twin", 5800, "Twin", 2, "standard", 2],
      [1, "Executive Suite", "Rooftop Executive Suite", 15500, "King", 3, "suite", 3],
    ],
    tables: [["1", "indoor", 4], ["2", "indoor", 4], ["3", "indoor", 2], ["4", "rooftop", 4], ["5", "rooftop", 6], ["6", "terrace", 2]],
    staff: { manager: true, receptionists: 2, waiters: 2, chefs: 1, housekeeping: 2, maintenance: 1 },
  },
  {
    key: "nagarkot",
    company: "himalayan",
    slug: "nagarkot",
    name: "Nagarkot Sunrise Resort",
    category: "Resort",
    starRating: 4,
    status: "approved",
    featured: true,
    city: "Nagarkot",
    address: "Nagarkot View Tower Road, Bhaktapur",
    coordinates: { latitude: 27.7172, longitude: 85.5206 },
    description:
      "Hillside resort at 2,100 m with balconies facing the Langtang and Everest ranges. Wake-up calls for sunrise, wood-fired heaters in winter and short hikes to Changunarayan.",
    amenities: ["Mountain view", "Free Wi-Fi", "Restaurant", "Bonfire area", "Hiking guides", "Parking", "Room heaters"],
    phone: "+977-1-6680123",
    email: "reservations.nagarkot@himalayan-hospitality.example.com",
    images: NAGARKOT_IMAGES,
    bank: { accountName: "Himalayan Hospitality Group Pvt. Ltd.", bankName: "Nabil Bank", accountNumber: "0101017505678", branch: "Bhaktapur" },
    serviceChargeRate: 10,
    rooms: [
      [4, "Garden View", "Garden View Room", 7200, "Double", 2, "standard", 1],
      [3, "Deluxe King", "Deluxe Mountain View", 9800, "King", 2, "deluxe", 2],
      [1, "Presidential Suite", "Himalayan Panorama Suite", 21000, "King", 4, "suite", 2],
    ],
    tables: [["1", "indoor", 4], ["2", "indoor", 4], ["3", "terrace", 4], ["4", "terrace", 6]],
    staff: { manager: false, receptionists: 1, waiters: 1, chefs: 1, housekeeping: 1, maintenance: 0 },
  },
  {
    key: "phewa",
    company: "phewa",
    slug: "phewa",
    name: "Phewa Lakeside Retreat",
    category: "Resort",
    starRating: 4,
    status: "approved",
    featured: true,
    city: "Pokhara",
    address: "Lakeside Road, Baidam-6, Pokhara",
    coordinates: { latitude: 28.2096, longitude: 83.9586 },
    description:
      "Garden resort on the quiet southern stretch of Lakeside with its own jetty for boats to Tal Barahi temple. Annapurna views from the pool deck and paragliding pickups at the gate.",
    amenities: ["Lake view", "Swimming pool", "Free Wi-Fi", "Restaurant", "Boat jetty", "Spa", "Airport pickup"],
    phone: "+977-61-465433",
    email: "frontdesk@phewa-retreats.example.com",
    images: PHEWA_IMAGES,
    bank: { accountName: "Phewa Lakeside Retreats Pvt. Ltd.", bankName: "Global IME Bank", accountNumber: "2201010004567", branch: "Lakeside" },
    serviceChargeRate: 10,
    rooms: [
      [4, "Standard Twin", "Standard Twin Garden Side", 6200, "Twin", 2, "standard", 1],
      [4, "Deluxe King", "Deluxe Lake View", 9400, "King", 2, "deluxe", 2],
      [2, "Executive Suite", "Annapurna Suite", 16500, "King", 3, "suite", 3],
    ],
    tables: [["1", "indoor", 4], ["2", "indoor", 4], ["3", "outdoor", 4], ["4", "outdoor", 6], ["5", "terrace", 2]],
    staff: { manager: true, receptionists: 1, waiters: 2, chefs: 1, housekeeping: 1, maintenance: 1 },
  },
  {
    key: "sarangkot",
    company: "phewa",
    slug: "sarangkot",
    name: "Sarangkot View Guest House",
    category: "Guest House",
    starRating: 3,
    status: "approved",
    featured: false,
    city: "Pokhara",
    address: "Sarangkot-2, Kaski",
    coordinates: { latitude: 28.2440, longitude: 83.9486 },
    description:
      "A simple, spotless guest house on the Sarangkot ridge, ten minutes above the paragliding launch. Home-cooked dal bhat and the best sunrise in Pokhara from the roof.",
    amenities: ["Mountain view", "Free Wi-Fi", "Home-cooked meals", "Rooftop terrace", "Parking"],
    phone: "+977-61-430987",
    email: "sarangkot@phewa-retreats.example.com",
    images: SARANGKOT_IMAGES,
    bank: null,
    serviceChargeRate: 0,
    rooms: [
      [3, "single", "Single Room", 2200, "Single", 1, "budget", 1],
      [3, "double", "Double Room with Balcony", 3200, "Double", 2, "budget", 2],
    ],
    tables: [["1", "rooftop", 4], ["2", "rooftop", 4]],
    staff: { manager: false, receptionists: 1, waiters: 1, chefs: 1, housekeeping: 0, maintenance: 0 },
  },
  {
    key: "chitwan",
    company: "terai",
    slug: "chitwan",
    name: "Rapti Riverside Jungle Lodge",
    category: "Resort",
    starRating: 3,
    status: "approved",
    featured: true,
    city: "Chitwan",
    address: "River Road, Sauraha, Chitwan",
    coordinates: { latitude: 27.5763, longitude: 84.4934 },
    description:
      "Mud-and-thatch cottages on the Rapti river bank facing the national park. Jeep safaris, canoe rides and Tharu stick dance evenings are booked at the lodge desk.",
    amenities: ["River view", "Free Wi-Fi", "Restaurant", "Jungle safari desk", "Garden", "Bicycle hire", "Parking"],
    phone: "+977-56-580124",
    email: "lodge@terai-wild.example.com",
    images: CHITWAN_IMAGES,
    bank: { accountName: "Terai Wild Resorts Pvt. Ltd.", bankName: "NIC Asia Bank", accountNumber: "3801010006789", branch: "Sauraha" },
    serviceChargeRate: 10,
    rooms: [
      [5, "villa", "Tharu Cottage", 7800, "Double", 2, "cottage", 1],
      [3, "deluxe", "Deluxe River Cottage", 9900, "King", 3, "cottage", 1],
    ],
    tables: [["1", "outdoor", 4], ["2", "outdoor", 4], ["3", "outdoor", 6], ["4", "indoor", 4]],
    staff: { manager: false, receptionists: 1, waiters: 1, chefs: 1, housekeeping: 1, maintenance: 0 },
  },
  {
    key: "lumbini",
    company: "lumbini",
    slug: "lumbini",
    name: "Lumbini Garden Guest House",
    category: "Guest House",
    starRating: 2,
    status: "pending",
    featured: false,
    city: "Lumbini",
    address: "Buddha Marg, Lumbini Sanskritik",
    coordinates: { latitude: 27.4833, longitude: 83.2767 },
    description:
      "Eight quiet rooms around a mango garden, a short cycle ride from the Maya Devi Temple. Vegetarian kitchen and bicycles for guests.",
    amenities: ["Garden", "Free Wi-Fi", "Vegetarian kitchen", "Bicycle hire"],
    phone: "+977-71-404322",
    email: "stay@lumbini-peace.example.com",
    images: LUMBINI_IMAGES,
    bank: null,
    serviceChargeRate: 0,
    rooms: [[4, "double", "Garden Double Room", 2800, "Double", 2, "budget", 1]],
    tables: [],
    staff: null,
  },
];

// ─────────────────────────────────────────────────────────────
// Menu (NPR). Each hotel gets the shared Nepali core plus its own extras.
// ─────────────────────────────────────────────────────────────

const food = (id) => `https://images.unsplash.com/photo-${id}?w=600&h=450&fit=crop`;

// [name, category, price, description, isVeg, spiceLevel, prepMinutes, image]
export const MENU_CORE = [
  ["Nepali Breakfast Set", "Breakfast", 550, "Puri, aloo tarkari, boiled egg, seasonal fruit and milk tea.", false, "mild", 15, food("1565557623262-b51c2513a641")],
  ["Himalayan Pancakes", "Breakfast", 420, "Buckwheat pancakes with local honey and banana.", true, "none", 12, food("1567620905732-2d1ec7ab7445")],
  ["English Breakfast", "Breakfast", 680, "Two eggs your way, sausage, hash brown, baked beans, toast.", false, "none", 18, food("1533089862017-5614ecb352ae")],
  ["Dal Bhat Tarkari Set", "Lunch", 650, "Steamed rice, black lentils, seasonal vegetable curry, saag, achar and papad. Refills included.", true, "medium", 20, food("1604329760661-e71dc83f8f26")],
  ["Thakali Khana Set (Chicken)", "Lunch", 850, "Thakali-style set with chicken curry, buckwheat dhido or rice, gundruk and timur achar.", false, "medium", 25, food("1603894584373-5ac82b2ae398")],
  ["Chicken Momo (10 pcs)", "Snacks", 450, "Steamed dumplings with spiced chicken, served with sesame-tomato achar.", false, "medium", 20, food("1534422298391-e4f8c172dddb")],
  ["Veg Momo (10 pcs)", "Snacks", 380, "Steamed dumplings with cabbage, paneer and spring onion.", true, "mild", 20, food("1534422298391-e4f8c172dddb")],
  ["Jhol Momo (10 pcs)", "Snacks", 480, "Chicken momo in a warm, tangy sesame-tomato broth.", false, "hot", 22, food("1534422298391-e4f8c172dddb")],
  ["Chicken Thukpa", "Dinner", 480, "Tibetan noodle soup with chicken, greens and a hint of timur.", false, "medium", 18, food("1547592166-23ac45744acd")],
  ["Veg Chowmein", "Lunch", 380, "Stir-fried noodles with cabbage, carrot and capsicum.", true, "mild", 15, food("1552611052-33e04de081de")],
  ["Chicken Sekuwa", "Dinner", 750, "Charcoal-grilled chicken marinated in Nepali spices, with beaten rice and achar.", false, "hot", 25, food("1603360946369-dc9bb6258143")],
  ["Paneer Butter Masala", "Dinner", 620, "Cottage cheese in a creamy tomato gravy, served with naan or rice.", true, "mild", 20, food("1567188040759-fb8a883dc6d8")],
  ["Aloo Tama Bodi", "Dinner", 420, "Classic Newari curry of potato, bamboo shoot and black-eyed beans.", true, "medium", 20, food("1455619452474-d2be8b1e70cd")],
  ["Samosa (3 pcs)", "Appetizers", 220, "Crisp pastry with spiced potato and peas, mint chutney.", true, "mild", 10, food("1601050690597-df0568f70950")],
  ["Chicken Choila", "Appetizers", 520, "Newari smoked chicken tossed with mustard oil, garlic and green chilli.", false, "very-hot", 15, food("1567620832903-9fc6debc209f")],
  ["Garlic Bread", "Appetizers", 280, "Toasted baguette with garlic butter and herbs.", true, "none", 8, food("1573140247632-f3a0f2f6b1b7")],
  ["Masala Chiya", "Drinks", 150, "Nepali milk tea brewed with ginger, cardamom and cloves.", true, "none", 5, food("1571934811356-5cc061b6821f")],
  ["Lemon Honey Ginger", "Drinks", 180, "Hot lemon with local honey and fresh ginger.", true, "none", 5, food("1513558161293-cdaf765ed2fd")],
  ["Sweet Lassi", "Drinks", 250, "Chilled yoghurt drink.", true, "none", 5, food("1623065422902-30a2d299bbe4")],
  ["Cappuccino", "Drinks", 260, "Double shot with steamed milk.", true, "none", 6, food("1572442388796-11668a67e53d")],
  ["Fresh Orange Juice", "Drinks", 320, "Pressed to order from seasonal oranges.", true, "none", 6, food("1613478223719-2ab802602423")],
  ["Mineral Water (1 L)", "Drinks", 80, "Sealed bottled water.", true, "none", 5, null],
  ["Yomari (2 pcs)", "Dessert", 260, "Newari steamed rice dumplings filled with chaku and sesame.", true, "none", 15, food("1590080875515-8a3a8dc5735c")],
  ["Gulab Jamun (2 pcs)", "Dessert", 220, "Warm milk dumplings in cardamom syrup.", true, "none", 5, food("1590080875515-8a3a8dc5735c")],
  ["Chocolate Brownie", "Dessert", 340, "Warm brownie with vanilla ice cream.", true, "none", 8, food("1606313564200-e75d5e30476c")],
];

export const MENU_EXTRAS = {
  thamel: [
    ["Newari Samay Baji", "Lunch", 780, "Beaten rice, buffalo choila, bara, black soybeans, egg and achar.", false, "hot", 20, food("1604329760661-e71dc83f8f26")],
    ["Margherita Pizza", "Dinner", 720, "Wood-fired with yak cheese and basil.", true, "none", 20, food("1574071318508-1cdbab80d002")],
  ],
  nagarkot: [
    ["Bonfire BBQ Platter", "Dinner", 1450, "Chicken sekuwa, pork ribs, grilled vegetables and garlic bread for two.", false, "medium", 35, food("1544025162-d76690b60944")],
    ["Hot Chocolate", "Drinks", 300, "Made with dark cocoa and whole milk.", true, "none", 6, food("1542990253-0d0f5be5f0c3")],
  ],
  phewa: [
    ["Fish Curry (Phewa Style)", "Dinner", 890, "Local fish in a mustard and tomato gravy, with rice.", false, "medium", 25, food("1579208575657-c595a05383b7")],
    ["Grilled Chicken Wrap", "Lunch", 560, "Grilled chicken, salad and yoghurt dressing in a tortilla.", false, "mild", 12, food("1626700051175-6818013e1d28")],
    ["Caesar Salad", "Appetizers", 480, "Romaine, parmesan, croutons and Caesar dressing.", false, "none", 10, food("1550304943-4f24f54ddde9")],
  ],
  sarangkot: [],
  chitwan: [
    ["Tharu Ghonghi Set", "Dinner", 680, "Traditional Tharu set with river snails, rice and greens.", false, "hot", 25, food("1455619452474-d2be8b1e70cd")],
    ["Fresh Lime Soda", "Drinks", 180, "Sweet, salted or mixed.", true, "none", 4, food("1513558161293-cdaf765ed2fd")],
  ],
  lumbini: [],
};

// ─────────────────────────────────────────────────────────────
// Guests (fictional). [fullname, email-local-part, phone, country]
// ─────────────────────────────────────────────────────────────

export const GUESTS = [
  ["Sita Gurung", "sita.gurung", "9841123456", "Nepal"],
  ["Ramesh Adhikari", "ramesh.adhikari", "9851234567", "Nepal"],
  ["Anjali Shrestha", "anjali.shrestha", "9803456789", "Nepal"],
  ["Prakash Thapa", "prakash.thapa", "9812345678", "Nepal"],
  ["Nisha Tamang", "nisha.tamang", "9861234509", "Nepal"],
  ["Bishal Karki", "bishal.karki", "9849876543", "Nepal"],
  ["Pooja Rai", "pooja.rai", "9842233445", "Nepal"],
  ["Suman Maharjan", "suman.maharjan", "9808765432", "Nepal"],
  ["Kabita Bhandari", "kabita.bhandari", "9845566778", "Nepal"],
  ["Dipesh Poudel", "dipesh.poudel", "9867788990", "Nepal"],
  ["Sunita Magar", "sunita.magar", "9817654321", "Nepal"],
  ["Aayush Joshi", "aayush.joshi", "9843344556", "Nepal"],
  ["Manisha KC", "manisha.kc", "9806655443", "Nepal"],
  ["Rohit Bhattarai", "rohit.bhattarai", "9852211334", "Nepal"],
  ["Laxmi Sherpa", "laxmi.sherpa", "9841998877", "Nepal"],
  ["Arjun Mehta", "arjun.mehta", "9810022334", "India"],
  ["Priya Nair", "priya.nair", "9810099887", "India"],
  ["Lukas Becker", "lukas.becker", "9801112233", "Germany"],
  ["Emma Wilson", "emma.wilson", "9801445566", "United Kingdom"],
  ["Yuki Tanaka", "yuki.tanaka", "9801778899", "Japan"],
  ["Chloe Martin", "chloe.martin", "9802001122", "France"],
  ["Daniel Kim", "daniel.kim", "9802334455", "South Korea"],
  ["Tashi Dolma", "tashi.dolma", "9846677889", "Nepal"],
  ["Hari Prasad Dahal", "hari.dahal", "9855012399", "Nepal"],
];

// Staff first names per role, rotated so every seeded staff member has a real-sounding name.
export const STAFF_NAMES = {
  hoteladmin: ["Anil Pradhan", "Sarita Lama", "Kiran Basnet", "Meena Thapa", "Nabin Rana"],
  manager: ["Sujan Malla", "Rekha Shah"],
  receptionist: ["Asmita Khadka", "Roshan Bista", "Shreya Pandey", "Gopal Tiwari", "Elina Shakya", "Binod Rawal"],
  waiter: ["Raju Tamang", "Kamal Thapa Magar", "Sanjay Lama", "Nirmala Rai", "Prem Gurung", "Dawa Sherpa", "Bimal Chaudhary"],
  chief: ["Dhan Bahadur Thapa", "Krishna Maharjan", "Pasang Sherpa", "Ram Kumar Shrestha", "Lila Tharu"],
  housekeeping: ["Sabitri Karki", "Maya Gurung", "Kamala Rai", "Sunmaya Tamang", "Gita Magar"],
  maintenance: ["Hari Bahadur KC", "Mohan Shrestha"],
};

// ─────────────────────────────────────────────────────────────
// Reviews (written per stay, matched to the hotel by keyword where useful)
// [rating, title, comment]
// ─────────────────────────────────────────────────────────────

export const REVIEW_TEXTS = [
  [5, "Felt like staying with family", "Staff remembered our names from the first evening and the rooftop breakfast with temple views was the highlight of our trip. Quiet room despite being so central."],
  [5, "Sunrise worth the early alarm", "They knocked at 5:30 for sunrise as promised and had hot tea waiting on the terrace. Rooms are warm and the bed was very comfortable."],
  [4, "Great location, small bathroom", "Walking distance to everything we wanted to see. The room was spotless; the bathroom is a little small but the shower pressure was good."],
  [5, "Best dal bhat of our trip", "The kitchen makes everything fresh and refills come without asking. Reception helped us rebook a cancelled bus at short notice."],
  [4, "Lovely garden and pool", "Quiet end of Lakeside with a beautiful garden. Wi-Fi was slow in the evenings but fine in the lobby. Would happily stay again."],
  [5, "Safari desk sorted everything", "The lodge arranged our jeep safari and canoe ride the same day. Cottage was cool and clean and we saw rhinos from the riverbank."],
  [3, "Nice place, slow service at dinner", "Room and views were lovely. Dinner took almost an hour on a busy night and one dish arrived cold, though they replaced it quickly."],
  [4, "Good value for the price", "Clean, simple rooms and very friendly owners. The climb up is steep with luggage, so ask for a pickup from Lakeside."],
  [5, "Perfect for a family trip", "Our kids loved the boat jetty and the staff kept an eye on them by the pool. Airport pickup was on time both ways."],
  [4, "Comfortable and well run", "Check-in was quick, the room had a proper heater and the hot water worked all day. Breakfast choice was a bit limited."],
];

export const FLAGGED_REVIEW = [1, "SCAM HOTEL AVOID!!!", "WORST STAY EVER!!!!! TOTAL SCAM, they charged me twice, read more at www.example.com"];

// ─────────────────────────────────────────────────────────────
// Stock (kitchen and housekeeping inventory)
// [name, category, quantity, unit, lowStockLevel, criticalLevel, unitCost, supplier]
// ─────────────────────────────────────────────────────────────

export const STOCK = [
  ["Basmati rice", "Grains & Cereals", 85, "kg", 40, 15, 165, "Asan Bazaar Wholesale"],
  ["Black lentils (maas)", "Grains & Cereals", 22, "kg", 15, 6, 210, "Asan Bazaar Wholesale"],
  ["Refined flour (maida)", "Grains & Cereals", 9, "kg", 15, 6, 95, "Bhat-Bhateni Supermarket"],
  ["Chicken (dressed)", "Meat & Poultry", 18, "kg", 12, 5, 420, "Kalimati Meat Supplier"],
  ["Buffalo meat", "Meat & Poultry", 4, "kg", 8, 4, 520, "Kalimati Meat Supplier"],
  ["Paneer", "Dairy", 6, "kg", 5, 2, 780, "DDC Dairy"],
  ["Milk (DDC)", "Dairy", 30, "L", 20, 8, 110, "DDC Dairy"],
  ["Potatoes", "Vegetables & Fruits", 60, "kg", 25, 10, 60, "Kalimati Vegetable Market"],
  ["Onions", "Vegetables & Fruits", 14, "kg", 20, 8, 95, "Kalimati Vegetable Market"],
  ["Tomatoes", "Vegetables & Fruits", 3, "kg", 10, 4, 80, "Kalimati Vegetable Market"],
  ["Timur (Sichuan pepper)", "Spices & Condiments", 1.5, "kg", 1, 0.3, 1800, "Local spice trader"],
  ["Cooking oil (mustard)", "Spices & Condiments", 25, "L", 15, 6, 290, "Bhat-Bhateni Supermarket"],
  ["Tea leaves (Ilam CTC)", "Beverages", 7, "kg", 5, 2, 650, "Ilam Tea Traders"],
  ["Mineral water (1 L)", "Beverages", 140, "bottles", 60, 24, 35, "Aqua Distributors"],
  ["Coffee beans", "Beverages", 2, "kg", 3, 1, 2200, "Nepal Coffee Growers"],
  ["Bath towels", "Linen & Towels", 80, "pcs", 40, 20, 650, "Kathmandu Linen House"],
  ["Bed sheets (king)", "Linen & Towels", 46, "pcs", 30, 15, 1450, "Kathmandu Linen House"],
  ["Toilet rolls", "Cleaning Supplies", 120, "rolls", 80, 30, 28, "Hygiene Mart"],
  ["Floor cleaner", "Cleaning Supplies", 6, "L", 10, 4, 240, "Hygiene Mart"],
  ["LED bulbs (9 W)", "Electronics & Equipment", 25, "pcs", 10, 5, 180, "Electro Nepal"],
];

// ─────────────────────────────────────────────────────────────
// CMS content
// ─────────────────────────────────────────────────────────────

export const HERO_BANNERS = [
  {
    title: "Stay somewhere that feels like Nepal",
    subtitle: "Heritage townhouses in Kathmandu, lake resorts in Pokhara and jungle lodges in Chitwan, booked directly with the hotel.",
    ctaText: "Find a stay",
    ctaLink: "/hotels",
    eyebrowText: "Hotels across Nepal",
    backgroundImage: PHOTO.phewa,
  },
  {
    title: "Wake up to the Himalaya",
    subtitle: "Mountain-view rooms in Sarangkot, above Pokhara, with sunrise over the Annapurnas from your balcony.",
    ctaText: "See mountain stays",
    ctaLink: "/hotels?destination=Pokhara",
    eyebrowText: "Mountain views",
    backgroundImage: PHOTO.sarangkot,
  },
];

// Page headers for the other public pages (Content → Hero banners → "Shown on").
export const PAGE_BANNERS = [
  { placement: "hotels", title: "Find your stay", subtitle: "Compare approved hotels across Nepal and book directly.", backgroundImage: PHOTO.lobby },
  { placement: "destinations", title: "Destinations", subtitle: "Where to go in Nepal, and where to stay when you get there.", backgroundImage: PHOTO.boudha },
  { placement: "offers", title: "Offers and deals", subtitle: "Current discounts from hotels on StayHaven.", backgroundImage: PHOTO.sarangkot },
  { placement: "memberships", title: "Membership", subtitle: "Member rates and perks at partner hotels.", backgroundImage: PHOTO.rooftopBar },
  { placement: "about", title: "About StayHaven", subtitle: "Booking and hotel operations, built in Kathmandu.", backgroundImage: PHOTO.ktmDurbar },
  { placement: "contact", title: "Contact us", subtitle: "Questions about a booking or listing your hotel? We'll get back to you.", backgroundImage: PHOTO.reception },
  { placement: "auth", title: "Welcome to StayHaven", subtitle: "Sign in to manage your bookings.", backgroundImage: PHOTO.phewa },
];

// [name, province, type, description, images, bestTime, weather, activities, isPopular, city]
// Hotel counts per destination are computed live from hotels in the city of the same name.
export const DESTINATIONS = [
  ["Kathmandu", "Bagmati", "cultural", "Durbar squares, stupas and the lanes of Thamel and Asan, with the valley's best Newari food.",
    [PHOTO.ktmDurbar, PHOTO.boudha, PHOTO.pashupati], "October to April", "Mild, dry winters", ["Heritage walks", "Swayambhunath at dawn", "Newari food tours"], true, "Kathmandu"],
  ["Pokhara", "Gandaki", "nature", "Phewa Lake, Annapurna views and the starting point for treks and paragliding.",
    [PHOTO.phewa, PHOTO.sarangkot, PHOTO.peacePagoda, PHOTO.devisFall], "September to November", "Warm days, cool nights", ["Paragliding", "Boating to Tal Barahi", "Sarangkot sunrise"], true, "Pokhara"],
  ["Chitwan", "Bagmati", "adventure", "Jungle safaris, one-horned rhinos and Tharu villages along the Rapti river.",
    [PHOTO.chitwan, PHOTO.elephants, PHOTO.rapti, PHOTO.tharu], "October to March", "Warm and humid", ["Jeep safari", "Canoe ride", "Tharu cultural dance"], true, "Chitwan"],
  ["Nagarkot", "Bagmati", "nature", "A ridge east of Kathmandu with one of the widest Himalayan panoramas near the valley.",
    [PHOTO.nagarkot], "October to December", "Cold, clear mornings", ["Sunrise viewpoint", "Hike to Changunarayan", "Village walks"], false, "Nagarkot"],
  ["Lumbini", "Lumbini", "spiritual", "Birthplace of the Buddha, with the Maya Devi Temple and monasteries from around the world.",
    [PHOTO.mayaDevi, PHOTO.lumbiniGarden, PHOTO.ashoka], "October to March", "Hot summers, mild winters", ["Maya Devi Temple", "Monastic zone by bicycle", "Peace Pagoda"], false, "Lumbini"],
];

export const OFFERS = [
  { title: "Stay 3 nights, pay for 2 in Nagarkot", description: "Book three nights at Nagarkot Sunrise Resort and the third night is on us. Valid on Garden View and Deluxe rooms.", discountPercent: 33, code: "NAGARKOT3", applicableTo: "rooms", image: PHOTO.nagarkot, days: 60 },
  { title: "15% off lake-view rooms", description: "Monsoon-season rate for Deluxe Lake View rooms at Phewa Lakeside Retreat.", discountPercent: 15, code: "PHEWA15", applicableTo: "rooms", image: PHOTO.phewa, days: 45 },
  { title: "Rs 500 off your dinner", description: "Rs 500 off any dinner bill of Rs 2,000 or more at participating hotel restaurants.", discountFlat: 500, code: "DINE500", applicableTo: "food", image: PHOTO.restaurant, days: 30 },
];

export const MEMBERSHIPS = [
  { tierName: "Silver", price: 2999, billingCycle: "yearly", description: "For occasional travellers.", features: ["5% off room rates at partner hotels", "Free early check-in when available", "Member-only offers by e-mail"], highlightFeature: "5% off every stay", color: "#94A3B8", isPopular: false },
  { tierName: "Gold", price: 5999, billingCycle: "yearly", description: "For regular travellers within Nepal.", features: ["10% off room rates at partner hotels", "Free late check-out until 2 pm", "One free airport pickup a year", "Priority support"], highlightFeature: "10% off and late check-out", color: "#D97706", isPopular: true },
  { tierName: "Platinum", price: 11999, billingCycle: "yearly", description: "For frequent guests and business travellers.", features: ["15% off room rates at partner hotels", "Room upgrade when available", "Two free airport pickups a year", "Dedicated support line"], highlightFeature: "15% off and upgrades", color: "#7C3AED", isPopular: false },
];

export const ABOUT = {
  companyStory:
    "StayHaven started in Kathmandu as a booking and front-desk system for small, owner-run hotels. Today it connects travellers directly with hotels across Nepal, and the same platform runs each hotel's rooms, restaurant, QR ordering and payments.",
  mission: "Make it easy to book a good stay anywhere in Nepal, and give the people who run those hotels simple tools that work on a phone.",
  vision: "Every independent hotel in Nepal able to take direct bookings and run its day-to-day operations from one place.",
  // Demo history and team for the About page. Replace in Content → About.
  milestones: [
    { year: "2023", title: "First hotels in Thamel", description: "Front desk, rooms and billing for three owner-run hotels in Kathmandu." },
    { year: "2024", title: "Restaurant and QR ordering", description: "Guests order from their table or room by scanning a QR code; the kitchen sees it instantly." },
    { year: "2025", title: "Pokhara, Nagarkot and Chitwan", description: "Partner hotels outside the valley, with Khalti and eSewa payments." },
    { year: "2026", title: "Direct booking for travellers", description: "Travellers book partner hotels on StayHaven and manage their stay from one guest portal." },
  ],
  teamMembers: [
    { name: "Anisha Shrestha", role: "Co-founder, operations", bio: "Ran front desk at a Thamel guesthouse for six years before StayHaven." },
    { name: "Bikash Tamang", role: "Co-founder, engineering", bio: "Builds the booking engine and the staff apps." },
    { name: "Sabina Gurung", role: "Hotel partnerships", bio: "Works with hotels in Pokhara and Nagarkot to get them set up." },
  ],
};

export const FOOTER = {
  quickLinks: [
    { label: "Home", href: "/" },
    { label: "Hotels", href: "/hotels" },
    { label: "Destinations", href: "/destinations" },
    { label: "Offers", href: "/offers" },
    { label: "Membership", href: "/memberships" },
    { label: "About us", href: "/about" },
    { label: "Contact", href: "/contactus" },
    { label: "Feedback", href: "/feedback" },
  ],
  contactInfo: { address: "Tridevi Marg, Thamel, Kathmandu 44600", phone: "+977-1-4412345", email: "support@stayhaven.test", hours: "Sunday to Friday, 9 am to 6 pm (Nepal time)" },
  socialLinks: [],
};

export const NEWSLETTER_EMAILS = [
  "pemba.sherpa@example.com", "rina.karki@example.com", "suman.adhikari@example.com", "olivia.hart@example.com",
  "kiran.joshi@example.com", "maya.lama@example.com", "dev.bhattarai@example.com", "lena.fischer@example.com",
  "aarati.pandey@example.com", "rohan.mehta@example.com", "nisha.rai@example.com", "tom.becker@example.com",
];

export const FEEDBACK = [
  ["Bimala Thapa", "9841567890", "bimala.thapa@example.com", "Kathmandu", "The booking confirmation e-mail arrived instantly and the hotel already had my details at check-in. Very smooth.", "reviewed"],
  ["Peter Lindqvist", "9801998811", "peter.l@example.com", "Stockholm", "Would be great to filter hotels by airport pickup.", "pending"],
  ["Sandeep Ghimire", "9860123123", "sandeep.g@example.com", "Pokhara", "eSewa payment went through but I had to refresh the page to see the confirmation.", "resolved"],
];

// Walk-in and OTA guests (no StayHaven account) are generated from these lists.
export const FIRST_NAMES_NP = ["Aarati", "Bibek", "Chandra", "Deepa", "Gaurav", "Indira", "Januka", "Kiran", "Mandira", "Nabin", "Ojaswi", "Pramod", "Rabina", "Sagar", "Sarita", "Sudip", "Trishna", "Umesh", "Yamuna", "Bhupendra", "Ishwor", "Kalpana", "Lokesh", "Menuka", "Niraj", "Puja", "Rupesh", "Shanti", "Tek", "Unnati"];
export const LAST_NAMES_NP = ["Acharya", "Basnet", "Bhattarai", "Chhetri", "Dhakal", "Ghimire", "Gurung", "Joshi", "Kafle", "Khadka", "Koirala", "Lama", "Magar", "Maharjan", "Neupane", "Pandey", "Pokharel", "Rai", "Rijal", "Sapkota", "Sharma", "Shrestha", "Subedi", "Tamang", "Thapa", "Upreti"];
export const INTERNATIONAL_GUESTS = [
  ["Sophie Laurent", "France"], ["Jonas Müller", "Germany"], ["Olivia Brown", "Australia"], ["Ravi Shankar", "India"], ["Mei Chen", "China"],
  ["Hiroshi Sato", "Japan"], ["Noah Smith", "United States"], ["Ananya Iyer", "India"], ["Lars Eriksen", "Norway"], ["Isabella Rossi", "Italy"],
  ["Ji-woo Park", "South Korea"], ["Thomas Dubois", "France"], ["Grace Taylor", "United Kingdom"], ["Rahul Verma", "India"], ["Sven Larsson", "Sweden"],
];
