import { Suspense } from 'react';
import BrandMark from './components/BrandMark.jsx';
import { Routes, Route, useLocation } from 'react-router-dom';
import { ErrorBoundary } from './features/ErrorBoundary.jsx';
import { lazyPage } from './features/lazyPage.jsx';
import App from './App.jsx';
import WeaveAssistant from './components/weave-ai/WeaveAssistant.jsx';
import LegacyRedirect from './features/LegacyRedirect.jsx';

// The landing page loads eagerly (it is the first thing most visitors see). Every other page is loaded on demand, so
// the 3D landing page and the heavy verification tools do not slow each other down.
const Login = lazyPage(() => import('./pages/Login.jsx'));
const NotFound = lazyPage(() => import('./pages/NotFound.jsx'));
const Register = lazyPage(() => import('./pages/Register.jsx'));
const VerifyEmail = lazyPage(() => import('./pages/VerifyEmail.jsx'));
const ForgotPassword = lazyPage(() => import('./pages/ForgotPassword.jsx'));
const ResetPassword = lazyPage(() => import('./pages/ResetPassword.jsx'));
const Dashboard = lazyPage(() => import('./pages/Dashboard.jsx'));
const Profile = lazyPage(() => import('./pages/Profile.jsx'));
const Settings = lazyPage(() => import('./pages/Settings.jsx'));
const HelpSupport = lazyPage(() => import('./pages/HelpSupport.jsx'));
const Security = lazyPage(() => import('./pages/Security'));
const ResearchLab = lazyPage(() => import('./pages/ResearchLab.jsx'));

// Verification Hub and one page per verification tool.
const VerificationHub = lazyPage(() => import('./pages/Verify.jsx'));
const FingerprintPage = lazyPage(() => import('./pages/verify/FingerprintPage.jsx'));
const ComparePage = lazyPage(() => import('./pages/verify/ComparePage.jsx'));
const PhotoComparisonPage = lazyPage(() => import('./pages/verify/PhotoComparisonPage.jsx'));
const PaymentPage = lazyPage(() => import('./pages/verify/PaymentPage.jsx'));
const VoicePage = lazyPage(() => import('./pages/verify/VoicePage.jsx'));
const AiImageAnalysis = lazyPage(() => import('./pages/AiImageAnalysis'));
const AiVideoAnalysis = lazyPage(() => import('./pages/AiVideoAnalysis'));
const DigitalSignature = lazyPage(() => import('./pages/DigitalSignature'));
const RiskAssessment = lazyPage(() => import('./pages/RiskAssessment'));
const Provenance = lazyPage(() => import('./pages/Provenance'));
const EmailAnalyzer = lazyPage(() => import('./pages/EmailAnalyzer.jsx'));

function RouteLoading() {
  return (
    <div className="tw-route-loading" role="status" aria-label="Loading page">
      <div className="tw-route-loading__brand">
        <BrandMark size={44} />
        <span className="tw-route-loading__ring" />
      </div>
    </div>
  );
}

// Every route of the app, plus the components that appear on every page.
export default function AppRoutes() {
  // The error boundary is keyed by the path: Back, Forward or any link clears an error and shows that page normally.
  const { pathname } = useLocation();
  return (
    <>
    <ErrorBoundary resetKey={pathname} name={`Page ${pathname}`}>
    <Suspense fallback={<RouteLoading />}>
      <Routes>
        <Route path="/" element={<App />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/security" element={<Security />} />
        <Route path="/research" element={<ResearchLab />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/help" element={<HelpSupport />} />

        {/* Verification Hub and dedicated tool pages */}
        <Route path="/verify" element={<VerificationHub />} />
        <Route path="/verify/fingerprint" element={<FingerprintPage />} />
        <Route path="/verify/compare" element={<ComparePage />} />
        <Route path="/verify/photo-comparison" element={<PhotoComparisonPage />} />
        <Route path="/verify/ai-image" element={<AiImageAnalysis />} />
        <Route path="/verify/ai-video" element={<AiVideoAnalysis />} />
        <Route path="/verify/voice" element={<VoicePage />} />
        <Route path="/verify/payment" element={<PaymentPage />} />
        <Route path="/verify/signature" element={<DigitalSignature />} />
        <Route path="/verify/signature/:recordId" element={<DigitalSignature />} />
        <Route path="/verify/risk" element={<RiskAssessment />} />
        <Route path="/verify/provenance" element={<Provenance />} />
        <Route path="/verify/provenance/:recordId" element={<Provenance />} />
        <Route path="/verify/email" element={<EmailAnalyzer />} />

        {/* Earlier addresses keep working (bookmarks, e-mailed links, saved PDF reports). */}
        <Route path="/ai-image" element={<LegacyRedirect to="/verify/ai-image" />} />
        <Route path="/ai-video" element={<LegacyRedirect to="/verify/ai-video" />} />
        <Route path="/provenance" element={<LegacyRedirect to="/verify/provenance" />} />
        <Route path="/provenance/:recordId" element={<LegacyRedirect to="/verify/provenance" />} />
        <Route path="/risk-assessment" element={<LegacyRedirect to="/verify/risk" />} />
        <Route path="/digital-signature" element={<LegacyRedirect to="/verify/signature" />} />
        <Route path="/digital-signature/:recordId" element={<LegacyRedirect to="/verify/signature" />} />
        <Route path="/email" element={<LegacyRedirect to="/verify/email" />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
    </ErrorBoundary>
    {/* The assistant has its own boundary: if it ever fails, the page keeps working and the assistant hides. */}
    <ErrorBoundary resetKey={pathname} name="Weave AI" fallback={null}>
      <WeaveAssistant />
    </ErrorBoundary>
    </>
  );
}
