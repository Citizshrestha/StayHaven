# Superadmin guide

The superadmin runs the platform: hotels, accounts, money owed by hotels, memberships and the public website. Sign in at `/staff/login`.

## Daily

- **Dashboard:** what needs you now: hotels waiting for approval, hotel bill payments to check, overdue bills, membership payments to approve. Each opens its page.
- **Hotel Management:** approve new hotels (they're hidden from guests until then), suspend or reopen them.
- **Memberships:** approve or reject bank-transfer payments for plans; extend or cancel a membership.
- **Hotel Bills:** confirm the payments hotels report ("I have paid"), or send a bill back as "not found" with a reason.
- **Review Moderation:** publish or hide reviews flagged by the automatic rules.
- **Messages:** the Contact Us inbox.

## Money

- **Finance:** commission earned, payouts, refunds across hotels. Guests pay hotels directly, so most refunds are the hotel's to send back; they show here as "Waiting for the hotel".
- **Hotel Bills:** on the 1st of each month (Nepal time) the system bills each hotel the platform's commission on the previous month's stays booked through the website (never walk-ins or other channels), emails the bills, and sends reminders before and after the due date. You can recalculate, email again, cancel, mark paid with a bank reference, or create a missed month by hand.
- **System Configuration:** room VAT rate and the platform commission rate. Per-hotel commission rules override the platform rate.

## Accounts

**User Management:** search all accounts, edit names, phones and roles, suspend, reset passwords (sends an email), restore deleted accounts. Promoting someone to superadmin shows a warning first. Role changes sign the person out everywhere.

## The public website

**Content Management:**

- banners per page, the About page (story, timeline, team), footer phone, email and social links
- newsletter subscribers (search, export, remove)
- **FAQ:** add, reorder, hide; "Add starter questions" adds 20 hidden drafts to read first
- **Legal pages:** Privacy Policy and Terms, each with a draft and numbered published versions. Start from the template, have a lawyer read it, publish with a "what changed" note. Numbers such as the VAT rate and refund hours are filled in from the live settings.

## Settings worth checking first

See the [go-live checklist](../go-live-checklist.md): the bank account for hotel bills (Memberships), VAT, commission, test email (System Configuration → Integrations), footer contacts, legal pages.
