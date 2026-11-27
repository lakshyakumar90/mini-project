import { createSlice } from '@reduxjs/toolkit';
import authService, { getStoredToken, setStoredToken } from '@/services/userService';
import socketService from '@/services/socketService';

const serializeError = (error) => {
  if (!error) return null;
  if (typeof error === 'string') return error;
  return error.response?.data?.message || error.message || 'Request failed';
};

const initialState = {
  user: null,
  token: getStoredToken(),
  isAuthenticated: false,
  loading: false,
  isAuthChecking: true,
  error: null
};

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    setAuthData: (state, action) => {
      const token = action.payload.token || action.payload.user?.token || getStoredToken();
      if (token) setStoredToken(token);
      state.user = action.payload.user || null;
      state.token = token || null;
      state.isAuthenticated = !!action.payload.user;
      state.loading = false;
      state.isAuthChecking = false;
      state.error = null;
    },
    clearAuthData: (state) => {
      setStoredToken(null);
      state.user = null;
      state.token = null;
      state.isAuthenticated = false;
      state.error = null;
      state.loading = false;
      state.isAuthChecking = false;
    },
    setLoading: (state, action) => {
      state.loading = action.payload;
    },
    setAuthChecking: (state, action) => {
      state.isAuthChecking = action.payload;
    },
    setError: (state, action) => {
      state.error = serializeError(action.payload);
      state.loading = false;
      state.isAuthChecking = false;
    },
    clearError: (state) => {
      state.error = null;
    },
    updateUserProfile: (state, action) => {
      if (state.user) {
        state.user = { ...state.user, ...action.payload };
      }
    }
  }
});

export const registerUser = (userData) => async (dispatch) => {
  try {
    dispatch(setLoading(true));
    const response = await authService.register(userData);
    dispatch(setAuthData(response));
    return response;
  } catch (error) {
    dispatch(setError(error));
    throw error;
  }
};

export const loginUser = ({ email, password }) => async (dispatch) => {
  try {
    dispatch(setLoading(true));
    const response = await authService.login(email, password);
    dispatch(setAuthData(response));
    return response;
  } catch (error) {
    dispatch(setError(error));
    throw error;
  }
};

export const logoutUser = () => async (dispatch) => {
  try {
    await authService.logout();
  } catch {
    // Even if server logout fails, clear client state & socket cleanly
  } finally {
    socketService.disconnect(dispatch);
    dispatch(clearAuthData());
  }
  return null;
};

export const updateUserProfile = (userData) => async (dispatch) => {
  try {
    dispatch(setLoading(true));
    const response = await authService.updateProfile(userData);
    dispatch(updateUserProfileAction(response.user));
    dispatch(setLoading(false));
    return response.user;
  } catch (error) {
    dispatch(setError(error));
    throw error;
  }
};

export const uploadAvatarThunk = (file) => async (dispatch) => {
  try {
    dispatch(setLoading(true));
    const response = await authService.uploadAvatar(file);
    dispatch(updateUserProfileAction(response.user));
    dispatch(setLoading(false));
    return response.user;
  } catch (error) {
    dispatch(setError(error));
    throw error;
  }
};

export const uploadCoverThunk = (file) => async (dispatch) => {
  try {
    dispatch(setLoading(true));
    const response = await authService.uploadCover(file);
    dispatch(updateUserProfileAction(response.user));
    dispatch(setLoading(false));
    return response.user;
  } catch (error) {
    dispatch(setError(error));
    throw error;
  }
};

export const getCurrentUser = () => async (dispatch) => {
  try {
    const response = await authService.getCurrentUser();
    dispatch(setAuthData(response));
    return response;
  } catch {
    dispatch(clearAuthData());
    return null;
  }
};

export const {
  setAuthData,
  clearAuthData,
  setLoading,
  setAuthChecking,
  setError,
  clearError,
  updateUserProfile: updateUserProfileAction
} = authSlice.actions;

export default authSlice.reducer;