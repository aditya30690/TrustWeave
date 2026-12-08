import { useSearchParams } from 'react-router-dom';
import { FeaturePage } from '../../features/AppFrame.jsx';
import FileIntegrityWorkspace from '../../components/FileIntegrityWorkspace.jsx';

// /verify/compare: compare a file with a saved fingerprint. /verify/compare?record=<id> fills in the record ID.
export default function ComparePage() {
  const [params] = useSearchParams();
  const record = (params.get('record') || '').trim().slice(0, 64);
  return (
    <FeaturePage featureKey="compare">
      {/* key: a different ?record= starts a fresh workspace with that record ID filled in */}
      <FileIntegrityWorkspace key={record} mode="compare" initialRecordId={record} />
    </FeaturePage>
  );
}
