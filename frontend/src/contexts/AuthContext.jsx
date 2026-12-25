import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { authAPI, endSession, rememberSession, restoreSession } from '../services/api';
import toast from 'react-hot-toast';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const queryClient = useQueryClient();
  const [user, setUser]         = useState(null);
  const [loading, setLoading]   = useState(true);
  const [freshLogin, setFreshLogin] = useState(false);

  // Use a ref to track mount state and avoid setState after unmount
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const initAuth = useCallback(async () => {
    try {
      const token = await restoreSession();
      if (!token) return;
      const { data } = await authAPI.me();
      if (mountedRef.current) setUser(data.data);
    } catch (err) {
      if (err.response?.status === 401) endSession();
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  // Run once on mount — stable reference via useCallback
  useEffect(() => {
    initAuth();
  }, [initAuth]);

  const login = useCallback(async (userID, password) => {
    const { data } = await authAPI.login({ userID, password });
    queryClient.clear();
    rememberSession(data.data.accessToken);
    const loggedInUser = data.data.user;
    setUser(loggedInUser);
    setFreshLogin(true); // Mark as explicit login — enables redirect logic
    return loggedInUser;
  }, [queryClient]);

  const logout = useCallback(async () => {
    try {
      await authAPI.logout();
      toast.success('Logged out successfully');
    } catch {
      toast.error('Signed out locally. Server logout could not be confirmed.');
    } finally {
      endSession();
      queryClient.clear();
      setUser(null);
      setFreshLogin(false);
    }
  }, [queryClient]);

  // Called after password change redirect to clear the flag
  const clearMustChangePassword = useCallback(() => {
    setUser(prev => prev ? { ...prev, mustChangePassword: false } : prev);
    setFreshLogin(false);
  }, []);

  const updateUser = useCallback((updates) => {
    setUser(prev => prev ? { ...prev, ...updates } : prev);
  }, []);

  // Stable context value — only rebuilds when state actually changes
  const value = React.useMemo(
    () => ({ user, loading, freshLogin, login, logout, updateUser, clearMustChangePassword }),
    [user, loading, freshLogin, login, logout, updateUser, clearMustChangePassword]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
};