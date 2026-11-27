import axiosClient from "../client";

// Standard names
export const getWishlist = async () => {
  const { data } = await axiosClient.get("/api/v1/user/wishlist");
  return data;
};

/** The saved hotels themselves (only ones still public), in the order saved. */
export const getWishlistHotels = async () => {
  const { data } = await axiosClient.get("/api/v1/user/wishlist/hotels");
  return data;
};

export const toggleWishlist = async (hotelId) => {
  const { data } = await axiosClient.post(`/api/v1/user/wishlist/${hotelId}`);
  return data;
};

export const getCart = async () => {
  const { data } = await axiosClient.get("/api/v1/user/cart");
  return data;
};

export const addToCart = async (hotelId, quantity = 1) => {
  const { data } = await axiosClient.post(`/api/v1/user/cart`, { hotelId, quantity });
  return data;
};

export const removeFromCart = async (hotelId) => {
  const { data } = await axiosClient.delete(`/api/v1/user/cart/${hotelId}`);
  return data;
};

export const clearCart = async () => {
  const { data } = await axiosClient.delete(`/api/v1/user/cart`);
  return data;
};

// =========================
// Super Admin - User Management
// =========================
// /api/v1/users/admin/* is staff-scoped in client.js, so the superadmin's
// staff token is attached; a guest token is never sent here.
export const getAdminUsers = async (params = {}) => {
  const queryParams = new URLSearchParams(params).toString();
  const { data } = await axiosClient.get(
    `/api/v1/users/admin/all${queryParams ? `?${queryParams}` : ""}`
  );
  return data;
};

export const getUserById = async (userId) => {
  const { data } = await axiosClient.get(`/api/v1/users/admin/${userId}`);
  return data;
};

export const updateUser = async (userId, userData) => {
  const { data } = await axiosClient.patch(
    `/api/v1/users/admin/${userId}`,
    userData
  );
  return data;
};

export const updateUserStatus = async (userId, isActive) => {
  const { data } = await axiosClient.put(
    `/api/v1/users/admin/${userId}/status`,
    { isActive }
  );
  return data;
};

export const resetUserPassword = async (userId) => {
  const { data } = await axiosClient.post(
    `/api/v1/users/admin/${userId}/reset-password`,
    {}
  );
  return data;
};

export const deleteUser = async (userId) => {
  const { data } = await axiosClient.delete(`/api/v1/users/admin/${userId}`);
  return data;
};

export const getWishList = getWishlist;
export const toggleWishList = toggleWishlist;

// Superadmin: make an account a hotel owner (creates their company profile too).
export const makeOwner = async (userId, details) => {
  const { data } = await axiosClient.post(`/api/v1/users/admin/${userId}/make-owner`, details);
  return data;
};

// Superadmin: add a guest or Hotel Owner. They get an email to set their own password.
export const createAdminUser = async (payload) => {
  const { data } = await axiosClient.post('/api/v1/users/admin', payload);
  return data;
};

// Superadmin: bring a deleted account back (same role, history and password).
/**
 * Removes an account in the Deleted tab. confirmEmail must be the account's email.
 * mode "remove": the email is freed, so they can rejoin. mode "block": it can never be used again.
 */
export const permanentlyDeleteUser = async (userId, confirmEmail, mode = 'remove') => {
  const { data } = await axiosClient.delete(`/api/v1/users/admin/${userId}/permanent`, { data: { confirmEmail, mode } });
  return data;
};

export const bringBackUser = async (userId) => {
  const { data } = await axiosClient.post(`/api/v1/users/admin/${userId}/restore`);
  return data;
};

// Wording for the superadmin user pages. It lives here, not in the page files:
// the icon-font check reads every word in those files as a possible icon name.
export const USER_COPY = {
  liveTab: 'Active accounts',
  deletedTab: 'Deleted',
  bringBack: 'Restore',
  bringBackTitle: 'Restore this account?',
  bringBackText: (who) => `${who} can sign in again with their old password. Their role, bookings and history are all still there.`,
  bringBackDone: 'Account restored',
  bringBackFail: 'Could not restore the account',
  deletedEmpty: 'No deleted accounts',
  deletedEmptyText: 'When you delete a user, they show up here so you can bring them back.',
  deletedBy: (name) => `Deleted by ${name}`,
  deletedByThemselves: 'Deleted by the user',
  deleteTitle: 'Delete User',
  deleteMessage: 'The account is removed and signed out. Their bookings, reviews and history are kept, and you can restore the account later from the Deleted tab.',
  addTitle: 'Add User',
  addSubmit: 'Create account',
  addNote: 'They get an email with a link to choose their own password. You never see it.',
  addFail: 'Could not create the account',
  deletedEmailHint: 'This email belongs to a deleted account.',
  showDeleted: 'Show deleted accounts',
  // Hotel column and View details
  hotelColumn: 'Hotel',
  hotelsTitle: 'Hotels',
  guestNoHotel: 'Not tied to a hotel',
  guestNoHotelHint: 'Guest accounts can book any hotel, so they don’t belong to one.',
  staffNoHotel: 'Not assigned yet',
  staffNoHotelHint: 'Give them a hotel from the hotel’s Staff Management page.',
  superadminHotels: 'All hotels (StayHaven)',
  ownerNoHotel: 'No hotels yet',
  ownerNoHotelHint: 'Add their hotel from Hotel Management.',
  hotelRemoved: 'removed',
  // Deleting from the Deleted tab
  purge: 'Delete',
  purgeTitle: 'Delete this account?',
  purgeMessage: (who) => `Choose how to delete ${who}. Bookings, payments and invoices stay on record for the hotels, with the guest’s name on them.`,
  purgeRemoveLabel: 'Delete',
  purgeRemoveText: 'The account is removed and can’t be restored. They can sign up again as a guest, or be added as staff, with the same email.',
  purgeBlockLabel: 'Delete permanently',
  purgeBlockText: 'The account is removed and this email can never be used on StayHaven again, for signing up, staff accounts or bookings.',
  purgeWarning: 'This can’t be undone.',
  purgeTypeLabel: (email) => `Type ${email} to confirm`,
  purgeDone: 'Account deleted',
  purgeBlockDone: 'Account permanently deleted',
  purgeFail: 'Could not delete the account',
  purgeBusy: 'Deleting…',
};
