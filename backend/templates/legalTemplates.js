// Starting text for the Privacy Policy, the Terms of Service and the FAQ.
//
// A superadmin loads these with "Start from template" in Content → Legal pages
// or "Add starter questions" in Content → FAQ, edits them, and publishes. They
// describe what StayHaven actually does (what it stores, who it shares with,
// the refund rule in utils/cancellationPolicy.js), with {{placeholders}} for
// figures that live in settings. They are a plain-language starting point, not
// legal advice: the business should have a lawyer check them before publishing.
//
// Body format (same as the editor): blank line = new paragraph, "- " = bullet,
// **text** = bold. Links to emails, phone numbers and https:// pages are made
// clickable on the page.

export const PRIVACY_TEMPLATE = Object.freeze({
  title: "Privacy Policy",
  intro:
    "This policy explains what personal information StayHaven collects when you use this website and its guest, hotel and staff apps, why we collect it, who we share it with and the choices you have. We follow Nepal's Individual Privacy Act, 2075 (2018) and the Individual Privacy Regulation, 2077 (2020).",
  sections: [
    {
      heading: "Who we are",
      body:
        "StayHaven runs this website, where travellers find and book hotels in Nepal, and the software hotels use to run their front desk, restaurant, housekeeping and maintenance.\n\nYou can reach us at {{supportEmail}} or {{supportPhone}}. Our office: {{companyAddress}}.",
    },
    {
      heading: "What we collect",
      body:
        "**When you create an account:** your name, email address, a username and your password. Passwords are stored scrambled (hashed), never as plain text. If you sign in with Google, we receive your name, email address and profile photo from Google.\n\n**When you book a stay:** the hotel, room, dates, number of guests, any special requests and your phone number. At check-in the hotel may record the identity document it is required to see.\n\n**When you pay:** the amount, the payment method and the payment's status and reference. Card payments go to our card processor and wallet payments to Khalti or eSewa; we never see or store your card number or wallet PIN. For bank transfers and hotel QR payments you give us the transaction ID or receipt details, and for wallets your wallet ID, so the payment can be checked.\n\n**During your stay:** room-service orders, requests such as extra towels or a repair, messages you send the hotel, and your bill.\n\n**Reviews and feedback:** the ratings and text you write. Public reviews show only your first name and the first letter of your last name.\n\n**Newsletter:** your email address, only if you sign up. Every newsletter has an unsubscribe link.\n\n**Technical information:** sign-in cookies that keep you signed in and protect forms, settings saved in your browser, and your IP address in our server logs, used to block abuse and keep the service secure.",
    },
    {
      heading: "Why we use it",
      body:
        "- To create and secure your account.\n- To make, change and cancel bookings, and send you confirmations, receipts and messages about your stay.\n- To take payments, refunds and membership fees, and to keep the records the law requires.\n- To let the hotel prepare for and serve you during your stay.\n- To show reviews and keep them honest.\n- To answer your questions and complaints.\n- To send the newsletter, if you asked for it.\n- To find and stop fraud, abuse and security problems.\n\nWe do not sell your personal information, and we do not use it to show you ads from other companies.",
    },
    {
      heading: "Who we share it with",
      body:
        "- **The hotel you book with:** your name, contact details, booking, requests, orders and messages, so it can host you. While you have a current stay, the hotel's front desk can see when you are using the guest portal.\n- **Payment providers:** Khalti, eSewa and our card processor, only what they need to take or refund a payment.\n- **Google:** only if you choose to sign in with Google.\n- **Service providers** that host our website, database and email, under agreements to keep your information safe and use it only for us.\n- **Authorities,** when Nepal's law requires it.",
    },
    {
      heading: "How long we keep it",
      body:
        "We keep your account while it is open. Booking, payment and invoice records are kept for as long as Nepal's tax and accounting laws require, even after an account is closed. Server logs are deleted after a short time. Newsletter addresses are removed when you unsubscribe or ask us to.",
    },
    {
      heading: "Your choices and rights",
      body:
        "- See and correct your name, phone number and photo in your guest dashboard under Profile.\n- Ask us for a copy of the personal information we hold about you.\n- Ask us to correct it, or to close your account and delete what we don't have to keep by law.\n- Unsubscribe from the newsletter at any time with the link in any newsletter.\n- Withdraw a consent you gave us. This doesn't affect what we did before.\n\nWrite to {{supportEmail}} for any of these. We may ask you to confirm who you are first, and we will reply within 30 days.",
    },
    {
      heading: "How we protect it",
      body:
        "The website uses an encrypted connection (HTTPS). Passwords are hashed. Staff can see only the hotel they work at, and only what their job needs. No system is perfectly secure; if a breach affects your information, we will tell you and the relevant authorities as the law requires.",
    },
    {
      heading: "Children",
      body:
        "Bookings must be made by an adult of 18 or over. We do not knowingly collect information from children except what a parent or guardian gives when booking for their family.",
    },
    {
      heading: "Changes to this policy",
      body:
        "When we change this policy we publish a new version on this page with its date. If a change matters to how we use your information, we will tell you by email or on the website before it takes effect.",
    },
    {
      heading: "Contact",
      body:
        "Questions or complaints about privacy: {{supportEmail}} or {{supportPhone}}, {{supportHours}}.",
    },
  ],
});

export const TERMS_TEMPLATE = Object.freeze({
  title: "Terms of Service",
  intro:
    "These terms apply when you use the StayHaven website or book a stay through it. By creating an account or making a booking you agree to them, so please read them. Each hotel may also have its own house rules, shown on its page.",
  sections: [
    {
      heading: "About StayHaven",
      body:
        "StayHaven is a booking platform. The hotels listed here are run by their owners, not by StayHaven. When you book, your stay is with the hotel. StayHaven takes the booking; you pay the hotel itself, and the hotel pays StayHaven a commission.",
    },
    {
      heading: "Your account",
      body:
        "- You must be 18 or over to make a booking.\n- Give correct details, and keep your password to yourself. You are responsible for bookings made with your account.\n- Tell us straight away at {{supportEmail}} if you think someone else is using your account.\n- We may suspend an account used for fraud, abuse of hotel staff or other guests, or to break these terms.",
    },
    {
      heading: "Prices, VAT and payment",
      body:
        "Room prices are in Nepali rupees (Rs). VAT of {{vatRate}}% is added to the room price and shown before you pay. The price you see when you book is the price you pay for the room; food, drinks, room service and other extras at the hotel are charged separately on your room bill.\n\nYour payment goes straight to the hotel. Depending on the hotel, you can pay online by Khalti or eSewa into the hotel's own account, or by bank transfer or the hotel's QR code. Bank transfer and QR payments are confirmed once the hotel has checked them; a booking paid that way is not confirmed until then.\n\nYou must pay everything on your room bill, including room service, before you check out.",
    },
    {
      heading: "Cancellations and refunds",
      body:
        "You can cancel a booking from your guest dashboard until you check in. The refund depends on how long before check-in you cancel, and is based on the money you actually paid. Each hotel sets its own cancellation rule: you see it on the hotel's page before you book and on your booking confirmation, and your booking keeps the rule that applied when you made it. If a hotel hasn't set its own rule, this one applies:\n\n- At least {{fullRefundHours}} hours before check-in: full refund.\n- Between {{partRefundHours}} and {{fullRefundHours}} hours before check-in: {{partRefundPercent}}% refund.\n- Less than {{partRefundHours}} hours before check-in: no refund.\n\nIf the hotel cancels your booking, you get everything you paid back. Once you have checked in, the stay can't be cancelled; ask the front desk if you want to leave early. If you don't arrive and don't cancel, the booking may be marked as a no-show and is not refunded.\n\nThe hotel received your payment, so the hotel sends any refund back, usually the way you paid. You get a notice when it has been sent. How long the money then takes to reach you depends on your bank or wallet. If a refund you are owed has not arrived, contact us and we will follow it up with the hotel.",
    },
    {
      heading: "Changing a booking",
      body:
        "To change dates, guests or rooms, contact the hotel. Changes depend on availability and may change the price.",
    },
    {
      heading: "Your stay",
      body:
        "Check-in and check-out times, and house rules such as smoking, pets and visitors, are set by each hotel and shown on its page. The hotel may ask for a valid identity document at check-in, as Nepal's law requires. You are responsible for damage you or your guests cause.",
    },
    {
      heading: "Membership",
      body:
        "A StayHaven membership gives the room discount shown for its plan on online bookings made while it is active. The discount is taken off the room price before VAT. Bookings made at a hotel's front desk don't get the member discount. A plan lasts for its billing period and can be renewed in its last {{membershipRenewDays}} days. Membership fees are not refunded once the plan has started, except where the law requires.",
    },
    {
      heading: "Reviews",
      body:
        "You can review a stay after you check out. Reviews must be about your own stay, honest and polite. We may refuse or remove reviews that are false, offensive, include personal information or advertise something. Hotels can reply publicly.",
    },
    {
      heading: "Using the website",
      body:
        "Don't misuse the website: no false bookings, no attempts to get around payment, no scraping, no trying to break in or overload it, and no harassing hotels or other guests. The website's design, text and software belong to StayHaven; photos and descriptions of hotels belong to the hotels.",
    },
    {
      heading: "Our responsibility",
      body:
        "We work to keep listings and prices correct and the website running, but we can't promise it will always be available or error-free. Each hotel is responsible for its rooms, service and facilities. As far as the law allows, StayHaven is not responsible for a hotel's failures, or for losses you could not reasonably have expected. Nothing in these terms takes away rights you have under Nepal's consumer protection law.",
    },
    {
      heading: "For hotels",
      body:
        "Hotels listed on StayHaven agree to a separate partner agreement. In short: StayHaven charges {{commissionRate}}% commission on the room price (before VAT) of stays booked on StayHaven, not on walk-in or front-desk bookings. Where the guest paid the hotel directly, the commission is billed on the 1st of each month and is due within {{hotelBillDueDays}} days.",
    },
    {
      heading: "Changes to these terms",
      body:
        "We may update these terms. The new version and its date are published on this page. Changes don't affect bookings already made.",
    },
    {
      heading: "Law and complaints",
      body:
        "These terms are governed by the laws of Nepal. If you have a complaint, write to {{supportEmail}} first and we will try to solve it. If we can't, disputes are decided by the courts of Nepal.",
    },
  ],
});

export const LEGAL_TEMPLATES = Object.freeze({ privacy: PRIVACY_TEMPLATE, terms: TERMS_TEMPLATE });

export const FAQ_STARTER = Object.freeze([
  { category: "booking", question: "Do I need an account to book?", answer: "Yes. A free account lets you see your bookings, pay, cancel, message the hotel and order room service during your stay. You can sign up with your email or with Google." },
  { category: "booking", question: "How do I know my booking is confirmed?", answer: "Online payments by Khalti or eSewa confirm the booking straight away, and you get an email. If you pay by bank transfer or a hotel's QR code, the booking is confirmed once the payment has been checked. You can see the status any time under Bookings in your guest dashboard." },
  { category: "booking", question: "Can I book more than one room?", answer: "Yes. Book each room separately, or contact the hotel for a group booking." },
  { category: "payments", question: "Which payment methods can I use?", answer: "You pay the hotel directly. Most hotels take Khalti or eSewa online, paid into the hotel's own account. Many also take bank transfer or their own eSewa, Khalti or Fonepay QR code, shown when you choose \"Bank transfer or QR\". Card payments are not offered for hotel stays." },
  { category: "payments", question: "Is VAT included in the price?", answer: "VAT of {{vatRate}}% is added to the room price. You see the room price, the VAT and the total before you pay." },
  { category: "payments", question: "How do I pay for room service and restaurant orders?", answer: "Orders during your stay go on your room bill. You can see and pay the bill in your guest dashboard under Billing, or at the front desk. The bill must be paid before check-out." },
  { category: "cancellations", question: "How do I cancel a booking?", answer: "Open Bookings in your guest dashboard and choose Cancel. You can cancel until you check in." },
  { category: "cancellations", question: "Will I get my money back if I cancel?", answer: "It depends on the hotel and on how early you cancel. Each hotel sets its own rule, shown on its page and on your booking confirmation. If a hotel hasn't set one:\n\n- At least {{fullRefundHours}} hours before check-in: full refund.\n- {{partRefundHours}} to {{fullRefundHours}} hours before: {{partRefundPercent}}% refund.\n- Less than {{partRefundHours}} hours before: no refund.\n\nIf the hotel cancels, you get everything back. Refunds are based on what you actually paid." },
  { category: "cancellations", question: "How long does a refund take?", answer: "The hotel received your payment, so the hotel sends the refund back, usually the way you paid, and you get a notice when it is sent. How long it then takes to reach you depends on your bank or wallet. If it doesn't arrive, contact us." },
  { category: "cancellations", question: "Can I change my dates?", answer: "Contact the hotel through the chat in your guest dashboard or by phone. Changes depend on availability and may change the price." },
  { category: "stay", question: "What are the check-in and check-out times?", answer: "Each hotel sets its own times. They are shown on the hotel's page and in your booking." },
  { category: "stay", question: "How do I ask for towels, cleaning or a repair?", answer: "Use Requests in your guest dashboard, or scan the QR code in your room. Your request goes straight to the hotel's housekeeping or maintenance team, and you see when it's done." },
  { category: "stay", question: "Can I order food to my room?", answer: "Yes, at hotels with a restaurant. Use Room service in your guest dashboard or the QR code in your room. The order is added to your room bill." },
  { category: "membership", question: "What does a membership give me?", answer: "A discount on the room price of online bookings while your membership is active. The discount for each plan is shown on the Memberships page and is taken off before VAT." },
  { category: "membership", question: "When can I renew my membership?", answer: "In the last {{membershipRenewDays}} days of your current plan. The new period starts when the current one ends, so you don't lose any days." },
  { category: "account", question: "I forgot my password. What do I do?", answer: "Choose \"Forgot password\" on the sign-in page and enter your email. We send you a code to set a new password." },
  { category: "account", question: "How do I change my name or phone number?", answer: "Open Profile in your guest dashboard. Your email address can't be changed there; write to {{supportEmail}} if you need to change it." },
  { category: "account", question: "How do I close my account?", answer: "Write to {{supportEmail}} from the email address on your account. We close it and delete what we don't have to keep by law. See our Privacy Policy for details." },
  { category: "hotels", question: "How can my hotel join StayHaven?", answer: "Contact us through the Contact page with your hotel's name and location. We check every hotel before it is listed." },
  { category: "hotels", question: "What does StayHaven charge hotels?", answer: "{{commissionRate}}% commission on the room price (before VAT) of stays booked on StayHaven. There is no commission on walk-in or front-desk bookings." },
]);
