import { FeaturePage } from '../../features/AppFrame.jsx';
import PhotoCompareWorkspace from '../../features/photo-compare/PhotoCompareWorkspace.jsx';

// /verify/photo-comparison: Smart Photo Comparison workspace (previous version kept in
// backups/photo-compare-2026-12-06/ and backups/unused-2026-12-07/).
export default function PhotoComparisonPage() {
  return (
    <FeaturePage featureKey="photo-comparison">
      <div className="verify__grid verify__grid--single">
        <PhotoCompareWorkspace />
      </div>
    </FeaturePage>
  );
}
