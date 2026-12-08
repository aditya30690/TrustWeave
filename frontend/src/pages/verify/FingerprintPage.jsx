import { FeaturePage } from '../../features/AppFrame.jsx';
import FileIntegrityWorkspace from '../../components/FileIntegrityWorkspace.jsx';

// /verify/fingerprint: create and save a SHA-256 fingerprint.
export default function FingerprintPage() {
  return (
    <FeaturePage featureKey="fingerprint">
      <FileIntegrityWorkspace mode="create" />
    </FeaturePage>
  );
}
