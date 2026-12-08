import { FeaturePage } from '../../features/AppFrame.jsx';
import VoiceCheck from '../../components/VoiceCheck.jsx';

// /verify/voice: the existing VoiceGuard check, unchanged.
export default function VoicePage() {
  return (
    <FeaturePage featureKey="voice">
      <div className="verify__grid verify__grid--single">
        <VoiceCheck />
      </div>
    </FeaturePage>
  );
}
