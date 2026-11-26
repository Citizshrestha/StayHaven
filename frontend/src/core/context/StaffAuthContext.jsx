/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import apiClient, { refreshSession } from "../api/client";
import {
  clearStaffSession,
  getStaffAccessToken,
  getStaffRole,
  getStaffUser,
  STAFF_STORAGE_KEYS,
  tokenExpiresAt,
  touchStaffSessionExpiry,
  updateStoredStaffUser,
} from "../utils/authSession";


// Create the context
const StaffAuthContext = createContext(null);

// Refresh this long before the access token's own `exp` (the server decides the
// lifetime via JWT_EXPIRE, so a fixed page-load interval drifts or overshoots).
const REFRESH_LEAD_MS = 2 * 60 * 1000;
const MIN_REFRESH_DELAY_MS = 5 * 1000;
const FALLBACK_REFRESH_DELAY_MS = 10 * 60 * 1000;
const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000;

const readInitialStaffUser = () => {
  const token = getStaffAccessToken();
  const user = getStaffUser();
  const role = getStaffRole() || user?.role;
  if (token && user && role) return user;
  return null;
};

export const StaffAuthProvider = ({ children }) => {
  const [staffUser, setStaffUser] = useState(readInitialStaffUser);
  const [isLoading, setIsLoading] = useState(false);
  const refreshTimerRef = useRef(null);

  // Track in-flight refresh so the timer never fires two simultaneous rotations
  const refreshInProgressRef = useRef(false);

  // Proactive token refresh function
  const refreshToken = useCallback(async () => {
    if (refreshInProgressRef.current) return false;
    refreshInProgressRef.current = true;
    try {
      await refreshSession("staff");
      return true;
    } catch {
      // Refresh token absent or expired — silently fail; the axios interceptor
      // in client.js will handle actual 401s from real API calls.
      return false;
    } finally {
      refreshInProgressRef.current = false;
    }
  }, []);

  // Proactive refresh, scheduled from the current token's `exp` and re-armed
  // after every refresh (including ones done by the 401 interceptor).
  const setupRefreshTimer = useCallback(() => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
    const schedule = () => {
      const token = getStaffAccessToken();
      if (!token) {
        refreshTimerRef.current = null;
        return;
      }
      const expiresAt = tokenExpiresAt(token);
      const rawDelay = expiresAt
        ? Math.max(MIN_REFRESH_DELAY_MS, expiresAt - Date.now() - REFRESH_LEAD_MS)
        : FALLBACK_REFRESH_DELAY_MS;
      const delay = Math.min(rawDelay, MAX_TIMEOUT_MS);
      refreshTimerRef.current = setTimeout(async () => {
        // Skip if another tab or request already rotated the token in the meantime.
        const current = getStaffAccessToken();
        if (!current) {
          setStaffUser(null);
          refreshTimerRef.current = null;
          return;
        }
        const currentExpiry = tokenExpiresAt(current);
        if (!currentExpiry || currentExpiry - Date.now() <= REFRESH_LEAD_MS + MIN_REFRESH_DELAY_MS) {
          // A failed refresh stops the timer; the 401 interceptor owns recovery.
          if (!(await refreshToken())) {
            refreshTimerRef.current = null;
            return;
          }
        }
        schedule();
      }, delay);
    };
    schedule();
  }, [refreshToken]);

  // Arm proactive refresh on mount if a persistent 24h session exists, and
  // keep staff auth synchronized across browser tabs (login, logout, property).
  useEffect(() => {
    try {
      const restored = readInitialStaffUser();
      setStaffUser(restored);
      if (restored) setupRefreshTimer();
    } catch (error) {
      console.error("Error checking auth:", error);
      clearStaffSession();
      setStaffUser(null);
    } finally {
      setIsLoading(false);
    }

    const onStorage = (event) => {
      if (event.key !== null && !STAFF_STORAGE_KEYS.includes(event.key)) return;
      const synced = readInitialStaffUser();
      setStaffUser(synced);
      if (synced) {
        setupRefreshTimer();
      } else if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
    window.addEventListener("storage", onStorage);

    return () => {
      window.removeEventListener("storage", onStorage);
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, [setupRefreshTimer]);

  // Login function - called after successful API login
  const login = (userData) => {
    setStaffUser(userData);
    updateStoredStaffUser(userData);
    touchStaffSessionExpiry();
    // Setup proactive refresh timer after login (next tick: some callers store
    // the access token right after calling login()).
    setTimeout(setupRefreshTimer, 0);
  };

  // Logout: clears local auth data immediately (callers navigate right after)
  // and revokes the refresh token on the server. The returned promise settles
  // when the server call finishes; it never rejects.
  const logout = () => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }

    const token = getStaffAccessToken();
    const revoke = token
      ? apiClient.post("/api/v1/staff/logout", {}, {
          headers: { Authorization: `Bearer ${token}` }, timeout: 8000,
        }).then(() => undefined, () => undefined) // offline / already signed out
      : Promise.resolve();

    setStaffUser(null);
    clearStaffSession();
    return revoke;
  };

  // Update user data (e.g., after profile update or active property switch)
  const updateUser = useCallback((updatedData) => {
    setStaffUser((prev) => {
      const newUser = { ...prev, ...updatedData };
      updateStoredStaffUser(newUser);
      return newUser;
    });
  }, []);

  // Computed values
  const isAuthenticated = !!staffUser;
  const staffRole = staffUser?.role || null;
  const activeProperty = staffUser?.activeProperty || null;

  const value = {
    staffUser,
    isAuthenticated,
    isLoading,
    staffRole,
    activeProperty,
    login,
    logout,
    updateUser,
  };

  return (
    <StaffAuthContext.Provider value={value}>
      {children}
    </StaffAuthContext.Provider>
  );
};

/**
 * useStaffAuth - Custom hook to access staff auth context
 * 
 * Usage:
 * const { staffUser, isAuthenticated, logout } = useStaffAuth();
 */
export const useStaffAuth = () => {
  const context = useContext(StaffAuthContext);
  
  if (!context) {
    throw new Error("useStaffAuth must be used within a StaffAuthProvider");
  }
  
  return context;
};

export default StaffAuthContext;
