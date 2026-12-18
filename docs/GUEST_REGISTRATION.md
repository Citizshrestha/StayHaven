# Guest registration at check-in

Nepal's directive of 12 Nov 2026 asks hotels to register every person staying, children included, with an official photo ID and contact details. StayHaven enforces this at check-in.

## What the desk records

For each guest: full name, nationality, photo ID type and number, permanent address and (adults) phone. Optional: date of birth, gender, email, temporary address, who issued the ID, visa number and "entered in FNMIS" for foreign guests.

Accepted IDs: citizenship certificate, passport, national ID, voter ID, driving licence, or another government photo ID.

- **Adults sharing a room** each sign the paper consent form ("Print consent form" in the register). Keep it with a copy of each ID, then tick "consent form signed" for each adult.
- **Children with a parent or guardian**: choose the adult, the relationship, and how it was checked (a document, or another reliable way). If anything seems wrong, don't check them in: inform the police.
- **Children alone or with someone else**: phone a parent, record their name and number, and tick that they agreed. Without agreement, inform the police.

## Check-in rule

Check-in (desk, reservation screen, walk-in, bulk, offline queue) waits until the register is complete. The server answers `409 REGISTRATION_INCOMPLETE` with `data.missing`. A manager, hotel admin or owner can check in anyway with a 5–300 character reason; it is logged as `checkin-without-registration`. Bulk and offline check-ins skip unregistered stays.

## ID photos

Optional. Re-encoded to JPEG (no camera or location data), at most 1600 px, stored privately in MongoDB. Every view is logged. Deleted automatically `GUEST_ID_PHOTO_RETENTION_DAYS` days after check-out (default 90); the register entry itself stays.

## Visitors and exports (API)

- `POST /api/v1/reception/visitors` signs a visitor in to a checked-in room (name, phone, ID type and number required); `POST /visitors/:id/sign-out`; `GET /visitors?inside=1`.
- `GET /api/v1/reception/guest-register?from=YYYY-MM-DD&to=YYYY-MM-DD&foreign=1` and `/guest-register/export` (CSV, hotel time zone, at most 92 days) for the police or for entering foreign guests in FNMIS. `GET /visitors/export` likewise.

Open **Register** in Reception or **More → Register** on a phone. Export only the dates needed and store files in the hotel's approved location.

## Not covered

FNMIS has no import format, so foreign guests are still entered in FNMIS by hand; the export and the "entered in FNMIS" tick help track it. The directive names no retention period for the register itself; ask your lawyer.
