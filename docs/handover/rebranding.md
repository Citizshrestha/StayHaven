# Rebranding

The product name, the main colour and the logo can be changed in one step with `tools/rebrand.mjs`. Hotel names, photos and texts are not part of this: each hotel sets its own in Hotel admin, and the site's content (About page, banners, footer contacts, FAQ, legal pages) is edited in Superadmin → Content management.

## 1. Preview

```bash
node tools/rebrand.mjs --name "Himalaya Stays"
```

This lists every file and how many places would change. **Nothing is written.**

## 2. Apply

```bash
node tools/rebrand.mjs --name "Himalaya Stays" --short "Himalaya" --color "#2563eb" --logo ./my-logo.png --apply
```

| Option | What it does |
|---|---|
| `--name` | The new product name, shown on every page, in emails and PDFs, in the browser tab and when the site is installed as an app. Up to 60 characters. A typed apostrophe becomes ’. The characters `" \` < > { } $` and backticks aren't allowed. |
| `--short` | Optional. The short name under the app icon on phones (up to 30 characters). Defaults to `--name`. |
| `--color` | Optional. The main colour, as hex (`#2563eb`). Changes `--color-primary` in `frontend/src/index.css` for the light theme, with a darker shade for hover. |
| `--logo` | Optional. A square PNG, at least 512×512. Copied over `frontend/public/logo.png` and the app icons in `frontend/public/icons/`. |
| `--from` | Optional. The current name, if it isn't StayHaven any more (for a second rename). |
| `--apply` | Write the changes. Without it, the tool only previews. |

## What changes, and what doesn't

**Changes:** the word "StayHaven" as a whole word, in the website, the API (emails, PDFs, messages), the app manifest, the docs and the tests.

**Doesn't change**, on purpose:

- Code names such as `isStayHavenBooking` or `getStayHavenBills`. Renaming them would change nothing anyone sees, and could break things.
- Lowercase values such as the `stayhaven.test` demo email addresses, database names, storage keys and package names.
- Text already saved in a database (content pages, emails already sent).

## 3. Check and commit

```bash
npm run check
```

Then open the site and look at the home page, a hotel page, a staff dashboard and an email. Commit when it looks right.

## Other things to change by hand

- **Colours beyond the main one.** Some screens use fixed Tailwind colour classes (for example `bg-teal-700`). Search for the colour name to change those.
- **The address in `vercel.json`**, if you move the API (see [settings.md](settings.md)).
- **The email sender name**: set `SMTP_FROM_NAME` and `SENDER_EMAIL` on the server.
- **The domain**: point your domain at Vercel, then update `CLIENT_URL`, `PAYMENT_CLIENT_URL`, the Google sign-in origins and the payment providers' return addresses.
- **Browser tab icon and social share image**: both use `frontend/public/logo.png`, so `--logo` covers them. For a different share image, change `og:image` in `frontend/index.html`.
