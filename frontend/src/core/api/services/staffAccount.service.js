import axiosClient from "../client";
import { createLogger } from "../../utils/logger.js";
import {
  clearStaffSession,
  getActiveProperty as readActiveProperty,
  getStaffAccessToken,
  getStaffRole as readStaffRole,
  getStaffUser,
  storeStaffSession,
} from "../../utils/authSession";

const logger = createLogger('StaffAPI');

// Staff Login
export const staffLogin = async (email, password) => {
  const response = await axiosClient.post("/api/v1/staff/login", {
    email,
    password,
  });

  if (response.data.success) {
    storeStaffSession(response.data);
  }

  return response.data;
};

// Staff Logout
export const staffLogout = async () => {
  try {
    await axiosClient.post("/api/v1/staff/logout");
  } catch (error) {
    logger.error("Logout error:", error);
  } finally {
    clearStaffSession();
  }
};

// Get Staff Profile
export const getStaffProfile = async () => {
  const response = await axiosClient.get("/api/v1/staff/me");
  return response.data;
};

// Check if staff is authenticated
export const isStaffAuthenticated = () => {
  return !!getStaffAccessToken();
};

// Get current staff user
export const getCurrentStaffUser = () => {
  return getStaffUser();
};

// Get staff role
export const getStaffRole = () => {
  return readStaffRole();
};

// Get active property
export const getActiveProperty = () => {
  return readActiveProperty();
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
export const getOrders = async (hotelId, status = "pending", orderType = "dineIn") => {
  const response = await axiosClient.get("/api/v1/staff/orders", {
    params: { hotelId, status, orderType }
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

// Is a reset link still usable? { valid, email?, message? }
export const checkResetToken = async (token) => {
  const response = await axiosClient.post("/api/v1/staff/reset-password/check", { token });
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

export const updateProfilePicture = async (file) => {
  const formData = new FormData();
  formData.append("profilePicture", file);

  const response = await axiosClient.patch("/api/v1/staff/profile-picture", formData, {
    headers: {
      "Content-Type": "multipart/form-data",
    },
  });

  return response.data;
};

export const updateStaffProfile = async ({ fullname, contact, username }) => {
  const response = await axiosClient.patch("/api/v1/staff/profile", {
    fullname,
    contact,
    username,
  });
  return response.data;
};
