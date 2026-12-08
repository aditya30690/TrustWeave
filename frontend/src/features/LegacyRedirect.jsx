import { Navigate, useLocation, useParams } from 'react-router-dom';

// Keeps old addresses and bookmarks working (/ai-image, /digital-signature/<id>, ...). The record ID, query string,
// hash and any navigation state (for example a record passed from a list) are carried over to the new address.
export default function LegacyRedirect({ to }) {
  const { recordId } = useParams();
  const location = useLocation();
  const path = recordId ? `${to}/${encodeURIComponent(recordId)}` : to;
  return <Navigate replace to={`${path}${location.search}${location.hash}`} state={location.state} />;
}
