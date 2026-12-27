import { Link, useLocation } from 'react-router-dom';
import InfoLayout from '../components/InfoLayout.jsx';
import './Security.css'; // shared button style

// Shown for any address that is not a TrustWeave page (a mistyped or old link), instead of an empty screen.
export default function NotFound() {
  const { pathname } = useLocation();
  return (
    <InfoLayout eyebrow="Page not found" title="This page does not exist" lede={`There is no TrustWeave page at ${pathname}. It may have moved, or the link may be mistyped.`}>
      <p className="info-notfound">
        <Link className="sc-btn" to="/verify">Go to verification tools</Link>{' '}
        <Link className="sc-btn" to="/">Back to the home page</Link>
      </p>
    </InfoLayout>
  );
}
