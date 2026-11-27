import { BrowserRouter as Router, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { Suspense, lazy, useEffect } from 'react';

// Components
import ErrorBoundary from './components/ErrorBoundary';
import ProtectedRoute from './components/ProtectedRoute';

// Layout
import MainLayout from './components/layout/MainLayout';

// Redux actions
import { getCurrentUser, clearAuthData } from './store/slices/authSlice';
import { setStoredToken, AUTH_EXPIRED_EVENT } from './services/apiClient';
import { refreshNetworkState } from './store/slices/connectionSlice';
import socketService from './services/socketService';

// Pages
import LandingPage from './pages/LandingPage';
import LoginPage from './pages/LoginPage';
import SignupPage from './pages/SignupPage';
import TermsPage from './pages/TermsPage';
import PrivacyPage from './pages/PrivacyPage';
import NotFoundPage from './pages/NotFoundPage';
const DocsPage = lazy(() => import('./pages/DocsPage'));

// Dashboard pages
import DashboardPage from './pages/DashboardPage';
import FeedPage from './pages/FeedPage';
import JobsPage from './pages/JobsPage';
import JobDetailPage from './pages/JobDetailPage';
import ConnectionsPage from './pages/ConnectionsPage';
import RequestsPage from './pages/RequestsPage';
import ChatPage from './pages/ChatPage';
import UserProfilePage from './pages/UserProfilePage';
import ProfilePage from './pages/ProfilePage';
import SearchPage from './pages/SearchPage';

const initializeTheme = () => {
  const savedTheme = localStorage.getItem('theme');

  if (
    savedTheme === 'dark' ||
    (!savedTheme && window.matchMedia('(prefers-color-scheme: dark)').matches)
  ) {
    document.documentElement.classList.add('dark');
  } else {
    document.documentElement.classList.remove('dark');
  }
};

// Picks up OAuth token from hash fragment (#oauth=success&token=...) or legacy query string,
// persists it, refreshes auth, and strips token immediately from browser URL
const OAuthTokenHandler = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useDispatch();

  useEffect(() => {
    const hashStr = location.hash ? location.hash.replace(/^#/, '') : '';
    const hashParams = new URLSearchParams(hashStr);
    const searchParams = new URLSearchParams(location.search);

    const isHashOAuth = hashParams.get('oauth') === 'success' && hashParams.get('token');
    const isQueryOAuth = searchParams.get('oauth') === 'success' && searchParams.get('token');

    if (isHashOAuth || isQueryOAuth) {
      const oauthToken = isHashOAuth ? hashParams.get('token') : searchParams.get('token');
      setStoredToken(oauthToken);
      dispatch(getCurrentUser());

      if (isQueryOAuth) {
        searchParams.delete('token');
        searchParams.delete('oauth');
      }
      navigate(
        {
          pathname: location.pathname,
          search: searchParams.toString() ? `?${searchParams.toString()}` : '',
          hash: ''
        },
        { replace: true }
      );
    }
  }, [location, navigate, dispatch]);

  useEffect(() => {
    const handleExpired = () => {
      socketService.disconnect(dispatch);
      dispatch(clearAuthData());
      navigate('/login?session=expired', { replace: true });
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, handleExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handleExpired);
  }, [navigate, dispatch]);

  return null;
};

const App = () => {
  const dispatch = useDispatch();
  const { isAuthenticated } = useSelector((state) => state.auth);

  useEffect(() => {
    dispatch(getCurrentUser());
    initializeTheme();
  }, [dispatch]);

  useEffect(() => {
    if (isAuthenticated) {
      dispatch(refreshNetworkState(true));
    }
  }, [isAuthenticated, dispatch]);

  return (
    <Router>
      <ErrorBoundary>
        <OAuthTokenHandler />
        <Routes>
          <Route
            path="/docs/*"
            element={
              <Suspense fallback={<div className="p-8 text-sm text-muted-foreground">Loading documentation…</div>}>
                <DocsPage />
              </Suspense>
            }
          />
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />

          <Route
            element={
              <ProtectedRoute>
                <MainLayout />
              </ProtectedRoute>
            }
          >
            <Route path="/feed" element={<FeedPage />} />
            <Route path="/jobs" element={<JobsPage />} />
            <Route path="/jobs/:id" element={<JobDetailPage />} />
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/user/:id" element={<UserProfilePage />} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/connections" element={<ConnectionsPage />} />
            <Route path="/requests" element={<RequestsPage />} />
            <Route path="/chat" element={<ChatPage />} />
          </Route>

          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </ErrorBoundary>
    </Router>
  );
};

export default App;
