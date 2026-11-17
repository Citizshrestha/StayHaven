# Legacy code (reference only)

These files are no longer loaded by the server. They are kept because they
contain logic that may be reused later:

| File | Replaced by | Why it is kept |
|---|---|---|
| `controllers/guestCommunicationController.js` | `receptionController.js` (`/reception/communications/*`) | HTML e-mail templates for booking confirmation and check-in / check-out reminders, for the automated reminders feature |
| `controllers/seed*.js`, `routes/seedRoutes.js` | `npm run seed` (`backend/seed/`) | Reference for the old per-module sample data |
| `scripts/*.js` | `npm run seed` | The old one-off seed, test and debug scripts. Several create partial data (e.g. `createHotelAdmin.js` creates a hotel admin with no company, who cannot sign in) |
| `middleware/multiTenancy.js` | `middleware/propertyScope.js`, `controllers/receptionScope.js` | Generic tenant middleware, never mounted |

Imports in these files point at their old locations, so they will not run
from here. Copy what you need back into the app rather than importing it.
This folder is excluded from linting.
