# Hotel Photos Checklist

A quick guide for preparing and uploading real photos for every hotel before going live. Never leave stock or demo photos on a live property.

## Photo requirements & limits

| Asset | Required / Recommended Count | Max File Size | Formats | Recommended Dimensions |
|---|---|---|---|---|
| **Hotel gallery photos** | **Min 1**, recommended **6–12**, max **20** per hotel | **5 MB** per photo | JPEG, PNG, WEBP | Landscape **16:10 or 16:9**, at least **1200 × 750 px** *(auto-capped at 2000 × 2000 px on upload)* |
| **Hotel logo** | 1 per hotel *(optional)* | **2 MB** | PNG, JPEG, WEBP | Square **400 × 400 px** (or transparent PNG) |
| **Room photos** | Include **1–2 photos per room type** in the Hotel Listing gallery *(see note below)* | **5 MB** per photo | JPEG, PNG, WEBP | Landscape **16:10 or 16:9**, at least **1200 × 750 px** |
| **Restaurant menu items** | Optional (1 per dish) | **5 MB** | JPEG, PNG, WEBP | Square or 4:3, at least **800 × 600 px** |

> **Note on Rooms:** The **Hotel Admin → Rooms** screen manages room numbers, types, nightly rates, capacity, and room QR codes rather than per-room image uploads. Guests browse your property's photos in the main hotel gallery, so upload clear photos of each room category (Standard, Deluxe, Suite, etc.) in **Hotel Listing → Photos** and order your best exterior or hero shot first.

## Recommended shot list per hotel (6–12 photos)

1. **Cover photo (Photo #1):** Clean exterior or signature view of the property (shown on search cards and as the main hero image).
2. **Lobby / Reception:** Front desk or entrance area.
3. **Rooms (2–4 photos):** At least one bright, wide shot of each main room type and bed setup.
4. **Bathroom (1–2 photos):** Clean, well-lit bathroom shot.
5. **Dining / Restaurant (1–2 photos):** Restaurant, rooftop, or breakfast area.
6. **Amenities / Views (1–2 photos):** Garden, pool, balcony view, or courtyard.

## Where to upload

- **Hotel photos:** Sign in as Hotel Owner or Hotel Admin → **Hotel Listing** → **Photos** section.
  - Drag and drop or click **Add photos** (up to **10 photos per upload**).
  - Click the **star icon** on any photo to set it as the **Cover photo** (position #1), or use the arrows to reorder.
  - The first real upload automatically replaces any default placeholder.
  - *(Superadmin can also manage a hotel's photos in **Superadmin → Hotel Management → Edit**.)*
- **Hotel logo:** **Hotel Listing** → **Name and logo** → **Upload logo**.
- **Menu dish photos:** **Hotel Admin → Restaurant → Menu** when adding or editing a dish.

## Server setup & fallback behavior

- **Cloudinary required:** Photo uploads require `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` on the API server (see [settings.md](settings.md)).
- **Missing or failed images:** Search cards (`/hotels`) show a clean neutral tile with a building icon if a hotel has no photo or an image fails to load; the hotel detail gallery falls back to a bundled default image until real photos are uploaded.
- **File validation:** Uploads are checked by actual file signature (JPEG, PNG, WEBP) on the server — renamed non-image files are rejected.
