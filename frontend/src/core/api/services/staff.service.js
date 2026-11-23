import axiosClient, { refreshSession } from "../client";

// Keep a staff session for this tab (sessionStorage only — a localStorage copy
// would survive tab close and browser restart, widening the window an XSS
// could steal a staff session in).
export const storeStaffSession = (data) => {
  if (!data?.success || !data.user) return;
  if (data.accessToken) sessionStorage.setItem("staffAccessToken", data.accessToken);
  sessionStorage.setItem("staffUserId", data.user._id);
  sessionStorage.setItem("staffUser", JSON.stringify(data.user));
  sessionStorage.setItem("staffRole", data.user.role);
  if (data.user.activeProperty) {
    sessionStorage.setItem("activeProperty", JSON.stringify(data.user.activeProperty));
  } else {
    sessionStorage.removeItem("activeProperty");
  }
};

// Staff Login
export const staffLogin = async (email, password) => {
  const response = await axiosClient.post("/api/v1/staff/login", { email, password });
  storeStaffSession(response.data);
  return response.data;
};

// Staff sign-in with Google (accounts that accepted their invitation with Google,
// or any staff account whose email is that Google account).
export const staffGoogleLogin = async (credential) => {
  const response = await axiosClient.post("/api/v1/staff/google-login", { credential });
  storeStaffSession(response.data);
  return response.data;
};

// ---- Staff invitations (/staff/onboard?token=...) ----

// Who is signed in on this device, sent so the invite page can offer one-click
// accept: the guest session (refreshed first if it has expired).
const guestBearer = async () => {
  if (!localStorage.getItem("userId")) return {};
  const stored = localStorage.getItem("accessToken");
  try {
    const exp = stored ? JSON.parse(atob(stored.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).exp : 0;
    if (exp * 1000 > Date.now() + 30000) return { Authorization: `Bearer ${stored}` };
  } catch { /* unreadable token: refresh below */ }
  try {
    const token = await refreshSession("guest");
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
};

// Guest keys end with the guest session: the account is now a staff account.
const dropGuestSession = () => {
  for (const key of ["accessToken", "userId", "role", "username", "fullname", "email", "profilePicture", "userRole"]) localStorage.removeItem(key);
};

export const verifyStaffInvite = async (token) => {
  const headers = await guestBearer();
  const response = await axiosClient.get(`/api/v1/staff/verify-invite/${encodeURIComponent(token)}`, { headers });
  return response.data;
};

export const acceptInviteWithPassword = async (token, password, fullname) => {
  const response = await axiosClient.post("/api/v1/staff/complete-onboard", { token, password, fullname });
  storeStaffSession(response.data);
  return response.data;
};

export const acceptInviteWithGoogle = async (token, credential) => {
  const response = await axiosClient.post("/api/v1/staff/complete-onboard/google", { token, credential });
  storeStaffSession(response.data);
  dropGuestSession();
  return response.data;
};

// An existing guest account: signed in on this device, or with its password.
export const acceptInviteAsExistingUser = async (token, password) => {
  const headers = password ? {} : await guestBearer();
  const response = await axiosClient.post("/api/v1/staff/accept-invite", password ? { token, password } : { token }, { headers });
  storeStaffSession(response.data);
  dropGuestSession();
  return response.data;
};

// Staff Logout
export const staffLogout = async () => {
  try {
    await axiosClient.post("/api/v1/staff/logout");
  } catch (error) {
    console.error("Logout error:", error);
  } finally {
    // Clear all staff data
    sessionStorage.removeItem("staffAccessToken");
    localStorage.removeItem("staffAccessToken");
    sessionStorage.removeItem("staffUser");
    sessionStorage.removeItem("staffUserId");
    sessionStorage.removeItem("staffRole");
    sessionStorage.removeItem("activeProperty");
    // Defensive: purge any pre-existing localStorage copies from before
    // these moved to sessionStorage.
    localStorage.removeItem("staffUser");
    localStorage.removeItem("staffUserId");
    localStorage.removeItem("staffRole");
    localStorage.removeItem("activeProperty");
    localStorage.removeItem("restaurant_orders");
  }
};

// Get Staff Profile
export const getStaffProfile = async () => {
  const response = await axiosClient.get("/api/v1/staff/me");
  return response.data;
};

// Check if staff is authenticated
export const isStaffAuthenticated = () => {
  return !!(sessionStorage.getItem("staffAccessToken"));
};

// Get current staff user
export const getCurrentStaffUser = () => {
  const user = sessionStorage.getItem("staffUser");
  return user ? JSON.parse(user) : null;
};

// Get staff role
export const getStaffRole = () => {
  return sessionStorage.getItem("staffRole");
};

// Get active property
export const getActiveProperty = () => {
  const property = sessionStorage.getItem("activeProperty");
  return property ? JSON.parse(property) : null;
};

// Update order status (for cross-dashboard sync)
export const updateOrderStatus = async (orderId, status) => {
  const response = await axiosClient.put(`/api/v1/staff/orders/${orderId}/status`, { status });
  return response.data;
};


// create order
export const createOrder = async (orderData) => {
  const response = await axiosClient.post("/api/v1/staff/create-order", orderData);
  return response.data;
};

// get order
export const getOrders = async (arg1, statusArg = "all", orderTypeArg = "all") => {
  // Backward compatible signature support:
  // - New: getOrders({ hotelId, status, orderType, page, limit, search })
  // - Old: getOrders(hotelId, status, orderType)
  const params = typeof arg1 === 'object' && arg1 !== null
    ? {
      hotelId: arg1.hotelId,
      status: arg1.status ?? "all",
      orderType: arg1.orderType ?? "all",
      page: arg1.page ?? 1,
      limit: arg1.limit ?? 100,
      search: arg1.search ?? "",
    }
    : {
      hotelId: arg1,
      status: statusArg,
      orderType: orderTypeArg,
      page: 1,
      limit: 100,
      search: "",
    };

  const response = await axiosClient.get("/api/v1/staff/orders", {
    params
  });

  return response.data;
};

// Delete an order
export const deleteOrder = async (orderId) => {
  const response = await axiosClient.delete(`/api/v1/staff/orders/${orderId}`);
  return response.data;
};

export const changePassword = async (currentPassword, newPassword) => {
  const response = await axiosClient.put("/api/v1/staff/change-password", { currentPassword, newPassword });
  return response.data;
}

export const forgotPassword = async (email) => {
  const response = await axiosClient.post("/api/v1/staff/forgot-password", { email });
  return response.data;
}

export const resetPassword = async (token, newPassword) => {
  const response = await axiosClient.post("/api/v1/staff/reset-password", { token, newPassword });
  return response.data;
}

// Update an order
export const updateOrder = async (orderId, orderData) => {
  const response = await axiosClient.put(`/api/v1/staff/orders/${orderId}`, orderData);
  return response.data;
}

export const sendOrderBill = async (orderId, payload) => {
  const response = await axiosClient.post(`/api/v1/staff/orders/${orderId}/send-bill`, payload);
  return response.data;
}

export const getMenuItems = async (hotelId, category = '', available = 'all') => {
  const response = await axiosClient.get('/api/v1/staff/menu-items', {
    params: { hotelId, category, available }
  });
  return response.data;
}

export const updateProfilePicture = async (file) => {
  const formData = new FormData();
  formData.append("profilePicture", file);

  const response = await axiosClient.patch("/api/v1/staff/profile-picture", formData, {
    headers: {
      "Content-Type": "multipart/form-data",
    },
  });

  return response.data;
}

// ═══════════════════════════════════════════
// MESSAGING - Edit, Delete, Block
// ═══════════════════════════════════════════

// Edit a message
export const editMessage = async (messageId, content) => {
  const response = await axiosClient.put(`/api/v1/staff/messages/${messageId}`, { content });
  return response.data;
};

// Delete a message
export const deleteMessage = async (messageId) => {
  const response = await axiosClient.delete(`/api/v1/staff/messages/${messageId}`);
  return response.data;
};

// Block a user
export const blockUser = async (userId, hotelId, reason = null) => {
  const response = await axiosClient.post(`/api/v1/staff/messages/block/${userId}`, {
    hotelId,
    reason,
  });
  return response.data;
};

// Unblock a user
export const unblockUser = async (userId) => {
  const response = await axiosClient.delete(`/api/v1/staff/messages/block/${userId}`);
  return response.data;
};

// Get blocked users list
export const getBlockedUsers = async () => {
  const response = await axiosClient.get('/api/v1/staff/messages/blocked');
  return response.data;
};
