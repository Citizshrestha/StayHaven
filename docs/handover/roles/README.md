# Role guides

One short guide per kind of user. Hand each person the guide for their role.

| Role | Signs in at | Dashboard | Guide |
|---|---|---|---|
| Guest | `/guest/login` | Guest portal | [guest.md](guest.md) |
| Superadmin (runs the platform) | `/staff/login` | Super admin | [superadmin.md](superadmin.md) |
| Hotel owner, hotel admin, manager | `/staff/login` | Hotel admin | [hotel-admin.md](hotel-admin.md) |
| Receptionist | `/staff/login` | Reception | [reception.md](reception.md) |
| Waiter | `/staff/login` | Waiter | [waiter.md](waiter.md) |
| Kitchen | `/staff/login` | Kitchen | [kitchen.md](kitchen.md) |
| Housekeeping | `/staff/login` | Housekeeping (phone first) | [housekeeping.md](housekeeping.md) |
| Maintenance | `/staff/login` | Maintenance (phone first) | [maintenance.md](maintenance.md) |

## Who can do what

| | Owner | Hotel admin | Manager | Receptionist |
|---|---|---|---|---|
| Sees | Every hotel of the company | Hotels assigned to them | Hotels assigned to them | Their hotel |
| Rooms, menus, hotel listing, payment settings | ✓ | ✓ | ✓ | |
| Invite staff, change roles | ✓ | ✓ | ✓ | |
| Approve refunds | ✓ | ✓ | ✓ | asks for them |
| Check out a guest who still owes money | ✓ (with a logged reason) | ✓ (with a logged reason) | ✓ (with a logged reason) | |
| Change guest email times | ✓ | ✓ | ✓ | sees them |
| Front desk: bookings, check-in/out, payments | ✓ | ✓ | ✓ | ✓ |

Owners, hotel admins and managers can also open the Reception dashboard.

A superadmin runs the whole platform: approves hotels, manages accounts, bills hotels. They don't see a hotel's day-to-day operations.

Staff accounts are created by invitation (Hotel admin → Staff Management). Removing someone, changing their role or deactivating them signs them out everywhere at once.
