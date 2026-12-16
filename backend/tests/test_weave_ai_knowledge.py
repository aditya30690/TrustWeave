"""Weave AI must describe what TrustWeave really does, so users get correct answers about passkeys and security."""

from app.api import weave_ai

PROMPT = weave_ai.SYSTEM_PROMPT


def test_passkeys_are_described_as_supported_with_steps():
    assert "Passkeys (biometric sign-in) ARE supported" in PROMPT
    for fact in ("Windows Hello", "Touch ID", "Face ID", "Android", "Security (top bar or profile menu) > Passkeys",
                 "Use this device (fingerprint, face or PIN)", "Sign in with Passkey", "localhost"):
        assert fact in PROMPT, fact


def test_security_features_and_recovery_are_covered():
    for fact in ("Two-factor authentication", "recovery codes", "active sessions",
                 "security events", "Forgot passphrase?", "30 minutes", "15 minutes", "Export my data",
                 "Delete account"):
        assert fact in PROMPT, fact


def test_all_tools_and_five_models_are_named():
    for tool in ("Create Digital Fingerprint", "Compare Files", "Digital Signature", "Digital Provenance",
                 "AI Image Detection", "AI Video Detection", "VoiceGuard", "Smart Photo Comparison",
                 "Payment Screenshot Verification", "Risk Assessment", "Email Analysis"):
        assert tool in PROMPT, tool
    for model in ("Detectra-OpenFake", "Smaug", "UnivFD", "DeepGuard", "AASIST"):
        assert model in PROMPT, model


def test_outdated_or_invented_claims_are_gone():
    assert "IndexedDB" not in PROMPT  # profile photos are stored on the server
    assert "You do not know their details" not in PROMPT
    assert "does not give authenticity percentages or scores" not in PROMPT  # the AI pages do show model scores
    assert "not proof" in PROMPT and "never proof that a payment happened" in PROMPT


def test_security_and_auth_pages_have_page_notes():
    for path in ("/security", "/login", "/register", "/forgot-password", "/reset-password", "/verify-email"):
        assert path in weave_ai.PAGE_NOTES, path
