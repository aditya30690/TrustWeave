"""Explainable content-trust risk scoring for TrustWeave.

How it works (all of it is visible in this file and at GET /api/risk/method):
  * Each rule is a fixed table entry with a fixed number of points. A rule fires only when the user's own answer
    matches it. Nothing is guessed, learned or random, so the same answers always give the same result.
  * gross risk points = the sum of the fired rules' points.
  * An answer of "unknown" or a check that was "not run" never adds points and never reduces them. It is listed
    separately as an unknown, together with how to find out.
  * Positive findings (for example "hash matches a saved record") earn a small fixed deduction each. Deductions are
    limited three ways: each finding is worth a fixed few points, all deductions together are capped, and they can
    only offset low and medium risk points. A high or critical risk is never reduced, because no positive finding
    proves that content is genuine.
  * final score = gross risk points - deductions, never below 0 and capped at 100. The gross points, the deductions
    and the final score are all returned separately.
  * Detector results (AI image, voice, payment check), whether entered by the user or, for the AI image check, produced
    by analysing the attached image, are only as reliable as those detectors. The evidence line of a finding says which.

The point values are expert-chosen heuristics. They have not been statistically validated.
"""

from dataclasses import dataclass
from datetime import datetime, timezone

from app.schemas.risk_assessment import (
    AUDIO_LIKE,
    IMAGE_LIKE,
    Coverage,
    PositiveItem,
    Recommendation,
    RiskAssessmentRequest,
    RiskAssessmentResponse,
    RiskItem,
    UnknownItem,
)

METHOD_VERSION = "1.1"  # 1.1: positive findings can earn limited deductions (1.0 never deducted anything)

# (lowest score, highest score, level, label, description)
LEVELS = [
    (0, 24, "low", "Low", "Few or no risk indicators were matched from the information given."),
    (25, 49, "medium", "Medium", "Some risk indicators were matched. Check them before relying on this content."),
    (50, 74, "high", "High", "Several or serious risk indicators were matched. Do not act on this content until they are resolved."),
    (75, 100, "critical", "Critical", "Many or severe risk indicators were matched. Treat this content as untrusted until independently verified."),
]

# Severity of a single finding comes from its points, so it can be explained in one line.
SEVERITY_BANDS = [(30, "critical"), (20, "high"), (10, "medium"), (0, "low")]

CATEGORIES = ("source", "behaviour", "technical")

# Findings of these severities are "serious": no positive finding can reduce their points.
SERIOUS_SEVERITIES = ("high", "critical")

# The most that positive findings can take off in total, however many there are.
DEDUCTION_CAP = 15


def severity_for(points: int) -> str:
    for minimum, name in SEVERITY_BANDS:
        if points >= minimum:
            return name
    return "low"


def level_for(score: int):
    for low, high, name, label, description in LEVELS:
        if low <= score <= high:
            return name, label, description
    raise ValueError("score out of range")


@dataclass(frozen=True)
class Rule:
    id: str
    category: str
    title: str
    points: int
    why: str
    mitigations: tuple


RULES = {
    rule.id: rule
    for rule in (
        Rule("SRC_KNOWN_UNVERIFIED_CHANNEL", "source", "Known sender, but through a channel that can be spoofed", 5,
             "Names, accounts and email addresses can be faked, so a familiar sender name alone is not proof of who sent it.",
             ("Confirm with the sender through a second channel you already trust, such as a phone number you already had.",)),
        Rule("SRC_PUBLIC_WEB_SOCIAL", "source", "Content came from the public web or social media", 8,
             "Public posts are easy to fake, repost out of context or alter, and the original author is often unknown.",
             ("Look for the original publisher and compare against other independent sources before trusting it.",)),
        Rule("SRC_FORWARDED_CHAIN", "source", "Content was forwarded through several people", 10,
             "Each forward can strip context, recompress or edit the content, and the original sender cannot be traced.",
             ("Ask for the original file from the first sender instead of a forwarded copy.",)),
        Rule("SRC_UNKNOWN_SENDER", "source", "Sender is unknown", 15,
             "Content from someone you cannot identify has no accountability and is the usual starting point for scams.",
             ("Do not act on it until the sender's identity is confirmed through an independent channel.",)),
        Rule("CTX_URGENCY", "behaviour", "Content creates urgency or pressure", 12,
             "Pressure to act quickly is a common social-engineering tactic because it stops people from checking.",
             ("Pause before acting. A genuine request can wait for a short verification call.",)),
        Rule("CTX_IDENTITY_UNCONFIRMED", "behaviour", "Sender's identity was not confirmed independently", 10,
             "Without a separate confirmation, you are relying on the content itself to prove who sent it.",
             ("Confirm the sender's identity using contact details you already hold, not details given in the message.",)),
        Rule("CTX_MONEY_OR_CREDENTIALS", "behaviour", "Content asks for money, payment or login details", 20,
             "Requests for money or credentials are the main goal of fraud and phishing, so they carry the most weight.",
             ("Never send money or credentials because of a message alone.",
              "Verify the request by calling the person or organisation on a number you already trust.")),
        Rule("CTX_HIGH_STAKES", "behaviour", "A financial, legal or safety decision depends on this content", 8,
             "The higher the consequences of being wrong, the more verification this content needs before use.",
             ("Require independent verification before making any decision based on this content.",)),
        Rule("COMBO_MONEY_UNCONFIRMED", "behaviour", "Money or login request from a sender who is not confirmed", 10,
             "A payment or credential request that comes from an unconfirmed, unknown or untraceable sender matches the common impersonation pattern.",
             ("Treat the request as fraud until the sender is verified through a separate channel.",)),
        Rule("TECH_INTEGRITY_MISMATCH", "technical", "File does not match its saved SHA-256 fingerprint", 30,
             "The bytes differ from the saved record, so the file was changed, re-encoded or is a different file. A mismatch does not say what changed.",
             ("Do not rely on this copy. Obtain the original file and compare it again.",
              "Find out who changed the file, and when.")),
        Rule("TECH_PAYMENT_INDICATORS", "technical", "Payment screenshot check found indicators", 25,
             "TrustWeave's payment screenshot check reported indicators on this screenshot. That is a warning, not proof of fraud.",
             ("Confirm the payment in your bank or payment app directly. Never rely on a screenshot.",)),
        Rule("TECH_VOICE_SPOOF", "technical", "Voice check scored the recording as likely synthetic", 25,
             "The voice model (AASIST) scored the audio as more likely spoofed. The model can be wrong, especially on phone-quality or compressed audio.",
             ("Verify the speaker by calling back on a known number or asking a question only the real person could answer.",)),
        Rule("TECH_AI_LIKELY_AI", "technical", "AI image check leaned towards AI-generated", 18,
             "The image detector scored this image as more likely AI-generated. Image detectors are unreliable and can mislabel real photos, so this carries moderate weight only.",
             ("Ask for the original photo with its metadata, or the source of the image.",
              "Look for the image in other independent places.")),
        Rule("TECH_AI_INCONCLUSIVE", "technical", "AI image check was inconclusive", 4,
             "The detector could not lean either way, which leaves the question of whether the image is real open.",
             ("Do not treat an inconclusive result as a pass.",)),
        Rule("TECH_METADATA_MISSING", "technical", "Image has no embedded metadata", 3,
             "Cameras normally embed metadata, but messaging apps and editors often strip it, so this is only a weak signal.",
             ("Ask for the original file if the image matters.",)),
    )
}

# Positive findings: id -> (title, note, fixed deduction in points). Only checks that can be verified earn points, and
# every amount is small on purpose: none of these proves that content is genuine. Findings worth 0 are the absence of
# a risk, which already scores 0, so deducting for them would count the same thing twice.
POSITIVES = {
    "POS_SOURCE_VERIFIED": ("Received directly from a verified person or channel",
                            "This lowers the chance of impersonation but does not prove the content is genuine.", 5),
    "POS_IDENTITY_CONFIRMED": ("Sender's identity was confirmed independently",
                               "Good practice. It confirms who sent it, not that the content is accurate.", 5),
    "POS_NO_MONEY_REQUEST": ("No request for money or login details", "Fraud usually aims at money or credentials.", 0),
    "POS_NO_URGENCY": ("No pressure to act quickly", "Absence of pressure is normal, not proof of safety.", 0),
    "POS_INTEGRITY_MATCH": ("File matches its saved SHA-256 fingerprint",
                            "The file is unchanged since it was fingerprinted. It does not prove it was genuine at that time.", 8),
    "POS_METADATA_PRESENT": ("Image has embedded metadata",
                             "Metadata can show where an image came from, but it is easy to edit or copy, so this is only a weak signal.", 2),
    "POS_AI_LIKELY_AUTHENTIC": ("AI image check leaned towards authentic",
                                "Image detectors can be wrong, so this is not proof the image is real.", 3),
    "POS_VOICE_BONAFIDE": ("Voice check scored the recording as bona fide",
                           "This does not confirm who is speaking, and the model can be wrong.", 5),
    "POS_PAYMENT_NO_INDICATORS": ("Payment screenshot check found no indicators",
                                  "This does not confirm that a payment happened. Check your bank directly.", 5),
}

LABELS = {
    "source": {
        "verified_direct": "received directly from a person or channel you have verified",
        "known_unverified_channel": "from a known sender through a channel that can be spoofed",
        "unknown_sender": "from an unknown sender",
        "public_web_social": "from the public web or social media",
        "forwarded_chain": "forwarded through several people",
    },
    "yesno": {"yes": "Yes", "no": "No"},
    "integrity": {"match": "matches", "mismatch": "does not match"},
    "metadata": {"present": "present", "missing": "missing"},
    "ai": {"likely_authentic": "Likely Authentic", "inconclusive": "Inconclusive", "likely_ai_generated": "Likely AI-Generated"},
    "voice": {"bonafide": "bona fide (genuine speech)", "spoof": "spoof (likely synthetic)"},
    "payment": {"no_indicators": "no indicators found", "indicators_found": "indicators found"},
}

LIMITATIONS = [
    "The point values are expert-chosen heuristics, not statistically validated. The score is a structured way to organise evidence, not a measured probability of fraud.",
    "The score reflects only what was entered. An unknown or unchecked item adds no points, so it can hide a real risk. Unknowns are listed separately for that reason.",
    f"Positive findings earn small fixed deductions (at most {DEDUCTION_CAP} points in total) and only against low and medium risks. They cannot reduce a high or critical risk, because none of them proves that content is genuine.",
    "Results from the AI image, voice and payment checks are only as reliable as those detectors, which can be wrong in both directions.",
    "TrustWeave does not verify digital signatures or content credentials, and a SHA-256 match only shows the file is unchanged since it was fingerprinted. It does not prove the content was genuine.",
    "This is decision support, not legal, financial or security advice.",
]


def applicable_checks(content_type: str):
    checks = ["integrity_check"]
    if content_type in IMAGE_LIKE:
        checks += ["metadata_check", "ai_image_check"]
    if content_type in AUDIO_LIKE:
        checks += ["voice_check"]
    if content_type == "payment_proof":
        checks += ["payment_check"]
    return checks


FACTORS_ALWAYS = ["source", "asks_for_money_or_credentials", "creates_urgency_or_pressure", "sender_identity_confirmed", "high_stakes"]

UNKNOWN_TEXT = {
    "source": ("Where the content came from", "The source is the strongest context for trusting any content.",
               "Find out who first sent or published it and through which channel."),
    "asks_for_money_or_credentials": ("Whether it asks for money or login details", "Requests for money or credentials are the main goal of most fraud.",
                                      "Read the content again for any request for payment, gift cards, codes, passwords or account details."),
    "creates_urgency_or_pressure": ("Whether it pressures you to act quickly", "Urgency is a common manipulation tactic.",
                                    "Check whether the content demands immediate action or threatens consequences."),
    "sender_identity_confirmed": ("Whether the sender's identity was confirmed", "An unconfirmed identity can be an impersonator.",
                                  "Contact the sender through a separate channel using details you already hold."),
    "high_stakes": ("Whether an important decision depends on it", "The stakes decide how much verification is needed.",
                    "Decide whether money, legal rights or safety depend on this content."),
    "integrity_check": ("Whether the file matches a saved fingerprint", "Without a saved SHA-256 record, changes to the file cannot be detected.",
                        "Use Verify, then Create fingerprint when you first hold the original, and Compare with saved record later."),
    "metadata_check": ("Whether the image has embedded metadata", "Metadata can show the camera or editing software, though it can also be forged or stripped.",
                       "Run the single-image analysis on the Verify page's Smart Photo Comparison tab."),
    "ai_image_check": ("Whether the image looks AI-generated", "AI-generated images are a common way to fabricate evidence.",
                       "Attach the image on this page to have it analysed automatically, or run the AI image analysis page and enter its result here. Treat it as weak evidence."),
    "voice_check": ("Whether the voice looks synthetic", "Voice cloning is used in impersonation scams.",
                    "Run the Voice check on the recording and enter its result here."),
    "payment_check": ("Whether the payment screenshot shows warning indicators", "Edited or fabricated payment screenshots are a common fraud.",
                      "Run the Payment screenshot check and enter its result here. Always confirm the payment in your bank."),
}


def _is_unknown(request: RiskAssessmentRequest, factor: str) -> bool:
    value = getattr(request, factor)
    return value in ("unknown", "not_run", "no_saved_record")


def _ai_image_evidence(request: RiskAssessmentRequest, outcome: str) -> str:
    """Says truthfully where the AI image result came from. The points are the same either way."""
    if request.ai_image_source == "automatic":
        return f"The attached image was analysed automatically by TrustWeave's AI image check, which {outcome}."
    return f"You entered that the AI image check {outcome}."


def _apply_deductions(positive_ids: list, gross_points: int, serious_points: int):
    """Works out how much each positive finding really deducts.

    Three limits, all visible in the method table: each finding is worth a fixed few points, the total can never pass
    DEDUCTION_CAP, and only low and medium risk points can be offset, so a high or critical risk is never reduced.
    Returns ({finding id: points deducted}, total deducted, plain-language note).
    """
    offsettable = gross_points - serious_points
    left = min(DEDUCTION_CAP, offsettable)
    applied = {finding: 0 for finding in positive_ids}
    for finding in sorted(positive_ids, key=lambda item: (-POSITIVES[item][2], item)):  # largest first, then by id
        take = min(POSITIVES[finding][2], left)
        applied[finding] = take
        left -= take

    total = sum(applied.values())
    wanted = sum(POSITIVES[finding][2] for finding in positive_ids)
    if wanted == 0:
        note = "No positive finding earned a deduction."
    elif total == wanted:
        note = f"All {total} deduction point(s) earned by positive findings were applied."
    elif offsettable == 0 and serious_points > 0:
        note = ("Positive findings could not reduce the score: every matched risk point belongs to a high or critical risk, "
                "and deductions never reduce those.")
    elif gross_points == 0:
        note = "There were no matched risk points to offset, so the positive findings deducted nothing."
    elif offsettable < DEDUCTION_CAP:
        note = f"Deductions were limited to {total} point(s), the low and medium risk points that could be offset."
    else:
        note = f"Deductions were limited to the {DEDUCTION_CAP}-point cap."
    return applied, total, note


def assess(request: RiskAssessmentRequest) -> RiskAssessmentResponse:
    """Scores one request. Pure function: no network, no database, no clock except the timestamp."""
    fired = []  # (rule_id, evidence)

    source = request.source
    source_rule = {
        "known_unverified_channel": "SRC_KNOWN_UNVERIFIED_CHANNEL",
        "public_web_social": "SRC_PUBLIC_WEB_SOCIAL",
        "forwarded_chain": "SRC_FORWARDED_CHAIN",
        "unknown_sender": "SRC_UNKNOWN_SENDER",
    }.get(source)
    if source_rule:
        fired.append((source_rule, f"You said the content came {LABELS['source'][source]}."))

    if request.creates_urgency_or_pressure == "yes":
        fired.append(("CTX_URGENCY", "You said the content creates urgency or pressure."))
    if request.sender_identity_confirmed == "no":
        fired.append(("CTX_IDENTITY_UNCONFIRMED", "You said the sender's identity was not confirmed independently."))
    if request.asks_for_money_or_credentials == "yes":
        fired.append(("CTX_MONEY_OR_CREDENTIALS", "You said the content asks for money, payment or login details."))
        if request.sender_identity_confirmed == "no" or source in ("unknown_sender", "forwarded_chain", "public_web_social"):
            fired.append(("COMBO_MONEY_UNCONFIRMED", "A money or login request together with an unconfirmed or untraceable sender."))
    if request.high_stakes == "yes":
        fired.append(("CTX_HIGH_STAKES", "You said an important decision depends on this content."))

    if request.integrity_check == "mismatch":
        fired.append(("TECH_INTEGRITY_MISMATCH", "You entered that the file does not match its saved fingerprint."))
    if request.payment_check == "indicators_found":
        fired.append(("TECH_PAYMENT_INDICATORS", "You entered that the payment screenshot check found indicators."))
    if request.voice_check == "spoof":
        fired.append(("TECH_VOICE_SPOOF", "You entered that the voice check scored the recording as spoof."))
    if request.ai_image_check == "likely_ai_generated":
        fired.append(("TECH_AI_LIKELY_AI", _ai_image_evidence(request, "said Likely AI-Generated")))
    elif request.ai_image_check == "inconclusive":
        fired.append(("TECH_AI_INCONCLUSIVE", _ai_image_evidence(request, "was Inconclusive")))
    if request.metadata_check == "missing":
        fired.append(("TECH_METADATA_MISSING", "You entered that the image has no embedded metadata."))

    gross_points = sum(RULES[rule_id].points for rule_id, _ in fired)
    serious_points = sum(RULES[rule_id].points for rule_id, _ in fired if severity_for(RULES[rule_id].points) in SERIOUS_SEVERITIES)
    offsettable_points = gross_points - serious_points

    ordered = sorted(fired, key=lambda item: (-RULES[item[0]].points, item[0]))
    risks = [
        RiskItem(
            id=rule_id,
            category=RULES[rule_id].category,
            title=RULES[rule_id].title,
            severity=severity_for(RULES[rule_id].points),
            priority=index + 1,
            points=RULES[rule_id].points,
            evidence=evidence,
            why=RULES[rule_id].why,
            mitigations=list(RULES[rule_id].mitigations),
        )
        for index, (rule_id, evidence) in enumerate(ordered)
    ]

    category_points = {name: 0 for name in CATEGORIES}
    for rule_id, _ in fired:
        category_points[RULES[rule_id].category] += RULES[rule_id].points

    factors = FACTORS_ALWAYS + applicable_checks(request.content_type)
    unknown_factors = [factor for factor in factors if _is_unknown(request, factor)]
    unknowns = [
        UnknownItem(id=f"UNKNOWN_{factor.upper()}", title=UNKNOWN_TEXT[factor][0],
                    why_it_matters=UNKNOWN_TEXT[factor][1], how_to_find_out=UNKNOWN_TEXT[factor][2])
        for factor in unknown_factors
    ]

    positive_ids = []
    if source == "verified_direct":
        positive_ids.append("POS_SOURCE_VERIFIED")
    if request.sender_identity_confirmed == "yes":
        positive_ids.append("POS_IDENTITY_CONFIRMED")
    if request.asks_for_money_or_credentials == "no":
        positive_ids.append("POS_NO_MONEY_REQUEST")
    if request.creates_urgency_or_pressure == "no":
        positive_ids.append("POS_NO_URGENCY")
    if request.integrity_check == "match":
        positive_ids.append("POS_INTEGRITY_MATCH")
    if request.metadata_check == "present":
        positive_ids.append("POS_METADATA_PRESENT")
    if request.ai_image_check == "likely_authentic":
        positive_ids.append("POS_AI_LIKELY_AUTHENTIC")
    if request.voice_check == "bonafide":
        positive_ids.append("POS_VOICE_BONAFIDE")
    if request.payment_check == "no_indicators":
        positive_ids.append("POS_PAYMENT_NO_INDICATORS")

    # Only matched risk points can be offset, and never the points of a high or critical risk (see _apply_deductions).
    applied_deductions, deduction_points, deduction_note = _apply_deductions(positive_ids, gross_points, serious_points)
    positives = [
        PositiveItem(id=finding, title=POSITIVES[finding][0], note=POSITIVES[finding][1],
                     nominal_deduction=POSITIVES[finding][2], applied_deduction=applied_deductions[finding])
        for finding in positive_ids
    ]

    raw_points = gross_points - deduction_points  # never below 0: deductions cannot exceed the offsettable points
    score = min(100, raw_points)
    level, level_label, level_description = level_for(score)

    # Recommendations: every distinct mitigation, ordered by the most serious finding it addresses.
    priority_for = {"critical": 1, "high": 2, "medium": 3, "low": 4}
    merged = {}
    for risk in risks:
        for action in risk.mitigations:
            entry = merged.setdefault(action, {"priority": 4, "addresses": []})
            entry["priority"] = min(entry["priority"], priority_for[risk.severity])
            entry["addresses"].append(risk.id)
    recommendations = [
        Recommendation(priority=value["priority"], kind="mitigation", action=action, addresses=value["addresses"])
        for action, value in merged.items()
    ]
    gap_priority = 3 if request.high_stakes == "yes" else 4
    for item in unknowns:
        recommendations.append(Recommendation(priority=gap_priority, kind="information_gap", action=item.how_to_find_out, addresses=[item.id]))
    recommendations.sort(key=lambda item: (item.priority, item.kind, item.action))

    answered = len(factors) - len(unknown_factors)
    percent = round(100 * answered / len(factors))
    confidence = "high" if percent >= 80 else "medium" if percent >= 50 else "low"
    coverage = Coverage(
        answered=answered,
        total=len(factors),
        percent=percent,
        confidence=confidence,
        note=f"{answered} of {len(factors)} relevant factors were answered. Confidence describes how complete the information is, not how accurate the rules are.",
    )

    if risks:
        top = ", ".join(f"{risk.title} (+{risk.points})" for risk in risks[:3])
        drivers = f" Largest contributors: {top}."
    else:
        drivers = " No risk rule matched the information given."
    unknown_text = f" {len(unknowns)} unknown factor(s) were not scored." if unknowns else ""
    deducted_text = f", {deduction_points} deducted for positive findings" if deduction_points else ""
    summary = (f"{level_label} risk, {score} out of 100. {len(risks)} risk indicator(s) matched "
               f"({gross_points} risk points{deducted_text}).{drivers}{unknown_text}")

    return RiskAssessmentResponse(
        method_version=METHOD_VERSION,
        assessed_at=datetime.now(timezone.utc).isoformat(),
        title=request.title,
        content_type=request.content_type,
        score=score,
        gross_risk_points=gross_points,
        deduction_points=deduction_points,
        raw_points=raw_points,
        capped=raw_points > 100,
        protected_points=serious_points,
        offsettable_points=offsettable_points,
        deduction_cap=DEDUCTION_CAP,
        deduction_note=deduction_note,
        level=level,
        level_label=level_label,
        level_description=level_description,
        summary=summary,
        category_points=category_points,
        risks=risks,
        unknowns=unknowns,
        positives=positives,
        recommendations=recommendations,
        coverage=coverage,
        limitations=LIMITATIONS,
    )


def method_description() -> dict:
    """The full scoring table, so the interface can show exactly how scores are calculated."""
    return {
        "method_version": METHOD_VERSION,
        "levels": [{"min": low, "max": high, "level": name, "label": label, "description": description}
                   for low, high, name, label, description in LEVELS],
        "severity_bands": [{"min_points": minimum, "severity": name} for minimum, name in SEVERITY_BANDS],
        "rules": [{"id": rule.id, "category": rule.category, "title": rule.title, "points": rule.points,
                   "severity": severity_for(rule.points), "why": rule.why}
                  for rule in sorted(RULES.values(), key=lambda item: (item.category, -item.points, item.id))],
        "deductions": {
            "cap": DEDUCTION_CAP,
            "protected_severities": list(SERIOUS_SEVERITIES),
            "rules": [{"id": finding, "title": title, "points": points}
                      for finding, (title, _note, points) in sorted(POSITIVES.items(), key=lambda item: (-item[1][2], item[0]))],
        },
        "principles": [
            "Gross risk points are added only when the user's own answer matches a risk rule. Unknown or unchecked items add nothing and subtract nothing.",
            f"Each verifiable positive finding earns a small fixed deduction (see the deductions table). All deductions together are capped at {DEDUCTION_CAP} points.",
            "Deductions can only offset low and medium risk points. A high or critical risk is never reduced, because no positive finding proves content is genuine.",
            "Final score = gross risk points - deductions, never below 0 and capped at 100. The same answers always give the same score.",
            "Point values are expert-chosen heuristics and have not been statistically validated.",
        ],
        "limitations": LIMITATIONS,
    }