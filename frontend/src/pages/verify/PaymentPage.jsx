import { FeaturePage } from '../../features/AppFrame.jsx';
import PaymentCheck from '../../components/PaymentCheck.jsx';

// /verify/payment: the existing payment screenshot check, unchanged.
export default function PaymentPage() {
  return (
    <FeaturePage featureKey="payment">
      <div className="verify__grid verify__grid--single">
        <PaymentCheck />
      </div>
    </FeaturePage>
  );
}
