"""
Rule-based email indicator analyzer.

This is NOT a machine-learning model and nothing here is trained. Every
result comes from fixed, readable rules (keyword patterns, URL checks and
header comparisons). Each rule has a weight; the risk score is the sum of the
weights of the rules that fired, capped at 100. It is a count of warning signs,
not a probability that the email is phishing.

Nothing is fetched from the network: links are never visited and no domain
reputation, age or blocklist is consulted.
"""

from __future__ import annotations

import ipaddress
import re
from email import message_from_string
from email.header import decode_header, make_header
from email.utils import parseaddr
from html.parser import HTMLParser
from urllib.parse import urlsplit

ANALYZER_VERSION = "1.0"

POINTS = {"low": 5, "medium": 12, "high": 25}
MEDIUM_FROM = 15
HIGH_FROM = 45

MAX_LINKS = 50
MAX_EXAMPLES = 3
MAX_EXCERPT = 80

# --------------------------------------------------------------------------
# Reference data (small, hand-written lists; deliberately not exhaustive)
# --------------------------------------------------------------------------

# Brand name as written in a sender name -> token used inside domain names.
BRANDS = {
    "paypal": "paypal", "microsoft": "microsoft", "outlook": "outlook",
    "office 365": "office365", "apple": "apple", "icloud": "icloud",
    "amazon": "amazon", "google": "google", "netflix": "netflix",
    "facebook": "facebook", "instagram": "instagram", "linkedin": "linkedin",
    "dropbox": "dropbox", "docusign": "docusign", "dhl": "dhl", "fedex": "fedex",
    "ups": "ups", "usps": "usps", "chase": "chase", "wells fargo": "wellsfargo",
    "bank of america": "bankofamerica", "citibank": "citibank", "hsbc": "hsbc",
    "sbi": "sbi", "icici": "icici", "hdfc": "hdfc", "paytm": "paytm",
    "irs": "irs", "coinbase": "coinbase", "binance": "binance",
    "whatsapp": "whatsapp", "adobe": "adobe",
}
BRAND_TOKENS = sorted(set(BRANDS.values()), key=len, reverse=True)

# Registrable domains that legitimately contain a brand token.
KNOWN_LEGIT = {
    "paypal.com", "microsoft.com", "microsoftonline.com", "office.com",
    "office365.com", "live.com", "outlook.com", "apple.com", "icloud.com",
    "amazon.com", "amazon.co.uk", "amazon.in", "amazon.de", "amazonaws.com",
    "google.com", "googleapis.com", "googleusercontent.com", "netflix.com",
    "facebook.com", "instagram.com", "linkedin.com", "dropbox.com",
    "docusign.com", "docusign.net", "dhl.com", "fedex.com", "ups.com",
    "usps.com", "chase.com", "wellsfargo.com", "bankofamerica.com",
    "citibank.com", "hsbc.com", "irs.gov", "coinbase.com", "binance.com",
    "whatsapp.com", "adobe.com", "paytm.com",
}

FREE_MAIL = {
    "gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com",
    "live.com", "aol.com", "proton.me", "protonmail.com", "icloud.com",
    "mail.com", "gmx.com", "yandex.com", "zoho.com", "rediffmail.com",
}

URL_SHORTENERS = {
    "bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly",
    "rebrand.ly", "cutt.ly", "shorturl.at", "tiny.cc", "rb.gy", "bit.do",
    "lnkd.in", "s.id", "t.ly",
}

# A weak signal only: plenty of legitimate sites use these too.
RISKY_TLDS = {
    "zip", "mov", "top", "xyz", "click", "country", "gq", "tk", "ml", "cf",
    "ga", "work", "support", "rest", "icu", "buzz", "cyou", "monster", "sbs",
    "cfd",
}

RISKY_EXTENSIONS = (
    ".exe", ".scr", ".bat", ".cmd", ".msi", ".js", ".vbs", ".jar", ".iso",
    ".img", ".apk", ".lnk",
)

# Approximation of a public-suffix list: enough for common cases such as
# example.co.uk, wrong for rare ones. Mentioned in the limitations.
SECOND_LEVEL_LABELS = {"co", "com", "org", "net", "gov", "edu", "ac", "or", "ne", "go"}

DIGIT_LOOKALIKES = str.maketrans({"0": "o", "1": "l", "3": "e", "5": "s"})
DIGIT_LOOKALIKES_I = str.maketrans({"0": "o", "1": "i", "3": "e", "5": "s"})

# --------------------------------------------------------------------------
# Text rules: (rule_id, category, severity, title, explanation, patterns)
# --------------------------------------------------------------------------

_TEXT_RULES = [
    ("urgent_language", "urgency", "medium",
     "Urgent or time-pressure wording",
     "Phishing often pushes you to act before you have time to check.",
     [r"\burgent(ly)?\b", r"\bimmediate(ly)?\b", r"\bact now\b",
      r"\bwithin (the next )?\d+ ?(hours?|hrs?|minutes?|days?)\b",
      r"\bexpires? (today|tonight|soon|in \d+)", r"\bfinal (notice|warning|reminder)\b",
      r"\blast (chance|warning)\b", r"\bas soon as possible\b", r"\bright away\b",
      r"\bwithout delay\b"]),
    ("account_threat", "threat", "medium",
     "Threat about your account or consequences",
     "Fear of losing access or of legal trouble is a common pressure tactic.",
     [r"\byour (\w+ ){0,2}account (has been|will be|is|was|may be) "
      r"(suspended|locked|closed|terminated|disabled|limited|compromised|restricted)",
      r"\bunauthori[sz]ed (login|sign-?in|activity|transaction|access)\b",
      r"\bunusual (sign-?in|activity|login)\b", r"\bsuspicious (activity|login|sign-?in)\b",
      r"\blegal action\b", r"\barrest(ed)?\b"]),
    ("credential_request", "credentials", "high",
     "Asks you to verify, confirm or log in",
     "Real services rarely ask you to confirm credentials through an emailed link.",
     [r"\bverify your (account|identity|password|e-?mail|information|details)\b",
      r"\bconfirm your (password|login|credentials|identity|account|details)\b",
      r"\b(log ?in|sign ?in) to (verify|confirm|restore|secure|unlock|reactivate|update)\b",
      r"\bupdate your (payment|billing|account|security|login) (information|details|method)\b",
      r"\bre-?enter your\b", r"\breset your password (now|immediately|here)\b",
      r"\byour password (has )?(expired|expires|will expire)\b"]),
    ("sensitive_data_request", "credentials", "high",
     "Asks you to send or enter sensitive data",
     "A request for codes, card, bank or ID details by email is a strong warning sign.",
     [r"\b(send|provide|share|reply with|enter|confirm|give|submit|type)\b[^.\n]{0,60}"
      r"\b(otp|one[- ]time (password|code|passcode)|verification code|pin|cvv|card number|"
      r"credit card|debit card|bank account|account number|routing number|"
      r"social security|ssn|passport|aadhaar|seed phrase|recovery phrase|private key|password)\b"]),
    ("money_transfer_request", "financial", "high",
     "Mentions gift cards, wire transfers or crypto payment",
     "These payment methods are hard to reverse and are favoured in scams.",
     [r"\bgift ?cards?\b", r"\bwire (transfer|the funds|money)\b",
      r"\bwestern union\b", r"\bmoneygram\b", r"\bbitcoin\b", r"\bcrypto(currency)? wallet\b",
      r"\busdt\b"]),
    ("billing_notice", "financial", "medium",
     "Overdue payment, invoice or balance notice",
     "Fake invoices and payment reminders are a common lure.",
     [r"\bpay(ment)? (is )?(overdue|outstanding|pending)\b",
      r"\boutstanding (invoice|balance)\b", r"\binvoice (is )?attached\b"]),
    ("prize_or_refund_lure", "lure", "medium",
     "Prize, refund or unclaimed-funds lure",
     "Unexpected rewards are used to get you to click or share details.",
     [r"\byou('ve| have) (won|been selected)\b", r"\bcongratulations\b", r"\blottery\b",
      r"\binheritance\b", r"\bclaim your (prize|reward|refund|gift)\b",
      r"\bunclaimed (funds|refund|package)\b", r"\brefund (is )?(pending|waiting|available)\b"]),
    ("secrecy_request", "social_engineering", "medium",
     "Asks you to keep it secret",
     "Secrecy stops you from checking with colleagues or the real organisation.",
     [r"\bkeep (this|it) (confidential|private|secret|between us)\b",
      r"\b(do not|don'?t) (tell|share|discuss)\b", r"\bstrictly confidential\b"]),
    ("executive_style_request", "social_engineering", "medium",
     "Executive-style request for a quick favour",
     "Short, urgent requests from a 'boss' are typical of business-email-compromise scams.",
     [r"\bare you (available|at your desk|free)\b",
      r"\bi('m| am) (in a meeting|travell?ing|unable to (talk|call))\b",
      r"\bquick (task|favou?r)\b", r"\bneed you to (handle|purchase|buy|process|transfer)\b"]),
    ("enable_macros", "attachment", "high",
     "Asks you to enable macros, content or editing",
     "This is a standard way to get malicious documents to run code.",
     [r"\benable (macros?|content|editing)\b"]),
    ("attachment_prompt", "attachment", "low",
     "Pushes you to open an attachment",
     "Attachments are not scanned here; treat unexpected ones with care.",
     [r"\b(open|see|view|download|review)( the)? attach(ed|ment)\b",
      r"\bpassword (for|to) (the )?(attached|zip|archive|file)\b"]),
    ("click_prompt", "link_lure", "low",
     "Tells you to click a link",
     "Not suspicious alone, but it is how most phishing is delivered.",
     [r"\bclick (here|the link|below|this link|on the link)\b",
      r"\b(follow|use) the link below\b", r"\btap (here|the link)\b"]),
    ("generic_greeting", "impersonation", "low",
     "Generic greeting",
     "Mass-sent messages often do not use your name.",
     [r"(?m)^\s*dear (customer|user|client|member|valued|account holder|sir|madam|"
      r"email user|beneficiary)\b"]),
    ("excess_punctuation", "style", "low",
     "Repeated exclamation marks",
     "Pressure and hype are common in scam messages.",
     [r"!{3,}"]),
]

_COMPILED_TEXT_RULES = [
    (rid, cat, sev, title, detail, [re.compile(p, re.IGNORECASE) for p in pats])
    for rid, cat, sev, title, detail, pats in _TEXT_RULES
]

URL_RE = re.compile(r"(?i)\b(?:https?://|www\.)[^\s<>\"'()\[\]{}]+")
DOMAIN_IN_TEXT_RE = re.compile(r"(?i)\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b")
EMAIL_IN_TEXT_RE = re.compile(r"(?i)[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})")
OFFICIAL_WORDS_RE = re.compile(
    r"(?i)\b(support|security|billing|service desk|help ?desk|admin|account team|customer care)\b"
)
AUTH_RE = {
    "spf": re.compile(r"(?i)\bspf=(\w+)"),
    "dkim": re.compile(r"(?i)\bdkim=(\w+)"),
    "dmarc": re.compile(r"(?i)\bdmarc=(\w+)"),
}

# --------------------------------------------------------------------------
# Evidence collection
# --------------------------------------------------------------------------


class _Findings:
    """Collects evidence. A rule scores once, however many times it matches."""

    def __init__(self) -> None:
        self._items: dict[str, dict] = {}

    def add(self, rule_id: str, category: str, severity: str, title: str,
            detail: str, example: str | None = None) -> None:
        item = self._items.get(rule_id)
        if item is None:
            item = {
                "rule_id": rule_id, "category": category, "severity": severity,
                "points": POINTS[severity], "title": title, "detail": detail,
                "count": 0, "examples": [],
            }
            self._items[rule_id] = item
        item["count"] += 1
        if example and example not in item["examples"] and len(item["examples"]) < MAX_EXAMPLES:
            item["examples"].append(example)

    def items(self) -> list[dict]:
        order = {"high": 0, "medium": 1, "low": 2}
        return sorted(self._items.values(), key=lambda i: (order[i["severity"]], i["rule_id"]))


def _excerpt(value: str) -> str:
    value = re.sub(r"\s+", " ", value).strip()
    return value if len(value) <= MAX_EXCERPT else value[: MAX_EXCERPT - 1] + "…"


def _defang(url: str) -> str:
    url = url.strip()[:200]
    url = re.sub(r"(?i)^http", "hxxp", url)
    return url.replace(".", "[.]")


# --------------------------------------------------------------------------
# Domain helpers
# --------------------------------------------------------------------------


def _registrable(host: str) -> str:
    labels = host.split(".")
    if len(labels) >= 3 and len(labels[-1]) == 2 and labels[-2] in SECOND_LEVEL_LABELS:
        return ".".join(labels[-3:])
    return ".".join(labels[-2:]) if len(labels) >= 2 else host


def _domain_lookalike_findings(host: str, where: str, findings: _Findings,
                               category: str) -> list[str]:
    """Checks a domain for brand tricks. Returns the titles of rules that fired."""
    fired: list[str] = []
    if not host or "." not in host:
        return fired

    def hit(rule: str, severity: str, title: str, detail: str) -> None:
        findings.add(f"{where}_{rule}", category, severity, title, detail, _excerpt(host))
        fired.append(title)

    reg = _registrable(host)
    reg_labels = reg.count(".") + 1
    sub_part = ".".join(host.split(".")[:-reg_labels])
    sld = reg.split(".")[0]
    legit = reg in KNOWN_LEGIT

    if "xn--" in host or not host.isascii():
        hit("punycode", "medium", "Domain uses punycode / non-ASCII characters",
            "Look-alike characters can make a fake domain resemble a real one.")

    if not legit:
        brand_in_sub = next((b for b in BRAND_TOKENS if b in sub_part), None)
        if brand_in_sub:
            hit("brand_subdomain", "high", "Brand name placed before an unrelated domain",
                "Something like paypal.com.example.net is not paypal.com; the real domain is the end part.")
        else:
            typo = None
            for table in (DIGIT_LOOKALIKES, DIGIT_LOOKALIKES_I):
                norm = sld.translate(table).replace("vv", "w").replace("rn", "m")
                typo = next((b for b in BRAND_TOKENS if b in norm and b not in sld), None)
                if typo:
                    break
            if typo:
                hit("typosquat", "high", "Domain imitates a brand with look-alike characters",
                    "Digits or letter pairs are swapped to resemble a real brand name.")
            elif sld != "" and any(b in sld for b in BRAND_TOKENS):
                hit("brand_lookalike", "medium", "Brand name inside an unrelated domain",
                    "The domain contains a well-known brand name but is not the brand's own domain.")
    return fired


# --------------------------------------------------------------------------
# Text, link and header checks
# --------------------------------------------------------------------------


def _check_text(text: str, findings: _Findings) -> None:
    for rule_id, category, severity, title, detail, patterns in _COMPILED_TEXT_RULES:
        for pattern in patterns:
            match = pattern.search(text)
            if match:
                findings.add(rule_id, category, severity, title, detail, _excerpt(match.group(0)))


class _AnchorParser(HTMLParser):
    """Collects (href, visible text) pairs from pasted HTML."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.anchors: list[tuple[str, str]] = []
        self._href: str | None = None
        self._text: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self._href = dict(attrs).get("href") or ""
            self._text = []

    def handle_data(self, data):
        if self._href is not None:
            self._text.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self._href is not None:
            self.anchors.append((self._href, "".join(self._text)))
            self._href = None


def _parse_url(raw: str):
    """Returns (host, parts, has_scheme) or None when the URL cannot be parsed."""
    raw = raw.strip().rstrip(".,;:!?")
    has_scheme = bool(re.match(r"(?i)https?://", raw))
    try:
        parts = urlsplit(raw if has_scheme else "http://" + raw)
        host = (parts.hostname or "").lower().rstrip(".")
        _ = parts.port  # raises ValueError for an invalid port
    except ValueError:
        return None
    return (host, parts, has_scheme) if host else None


def _check_link(raw_url: str, shown_text: str | None, findings: _Findings) -> dict:
    flags: list[str] = []

    def hit(rule_id: str, severity: str, title: str, detail: str) -> None:
        findings.add(rule_id, "link", severity, title, detail, _defang(raw_url))
        flags.append(title)

    parsed = _parse_url(raw_url)
    result = {"display": _defang(raw_url), "flags": flags}
    if parsed is None:
        hit("link_malformed", "medium", "Link that could not be parsed",
            "Malformed links can be used to confuse filters and readers.")
        return result

    host, parts, has_scheme = parsed
    labels = host.split(".")

    is_ip = False
    try:
        ipaddress.ip_address(host)
        is_ip = True
    except ValueError:
        if host.isdigit() or host.startswith("0x"):
            is_ip = True
    if is_ip:
        hit("link_ip_address", "high", "Link points to an IP address",
            "Legitimate services almost always use a domain name.")

    if "@" in parts.netloc:
        hit("link_userinfo", "high", "Link contains a user@host trick",
            "Text before the @ is ignored; the real destination is after it.")

    if has_scheme and parts.scheme == "http":
        hit("link_not_https", "low", "Link does not use HTTPS",
            "Unencrypted links are weaker, though many fake sites use HTTPS too.")

    if host in URL_SHORTENERS or _registrable(host) in URL_SHORTENERS:
        hit("link_shortener", "medium", "URL shortener hides the destination",
            "You cannot see where a shortened link goes without opening it.")

    if not is_ip and labels[-1] in RISKY_TLDS:
        hit("link_risky_tld", "low", "Domain ends in a TLD often used for abuse",
            "A weak signal: many legitimate sites use these endings too.")

    if len(labels) >= 5:
        hit("link_many_subdomains", "low", "Unusually many subdomains",
            "Long host names can hide the real domain.")

    if host.count("-") >= 3:
        hit("link_many_hyphens", "low", "Domain contains many hyphens",
            "Keyword-stuffed domains are common on fake sites.")

    if len(raw_url) > 250:
        hit("link_very_long", "low", "Very long URL",
            "Long URLs can bury the real destination.")

    if parts.path.lower().endswith(RISKY_EXTENSIONS):
        hit("link_risky_file", "medium", "Link to an executable or script file",
            "Downloading such files is a common way to deliver malware.")

    if not is_ip:
        for title in _domain_lookalike_findings(host, "link", findings, "link"):
            flags.append(title)

    # Visible text that shows one domain while the link goes to another.
    if shown_text:
        shown = DOMAIN_IN_TEXT_RE.search(shown_text)
        if shown:
            shown_host = shown.group(0).lower()
            if _registrable(shown_host) != _registrable(host):
                hit("link_text_mismatch", "high", "Link text shows a different domain than the link target",
                    "The text you see names one site but the link opens another.")
    return result


def _check_links(text: str, findings: _Findings) -> tuple[list[dict], bool]:
    targets: list[tuple[str, str | None]] = []

    if "<a" in text.lower():
        parser = _AnchorParser()
        try:
            parser.feed(text)
            parser.close()
        except Exception:  # malformed HTML must never break the analysis
            pass
        targets.extend((h.strip(), t) for h, t in parser.anchors if h.strip())

    seen = {t[0] for t in targets}
    for match in URL_RE.finditer(text):
        url = match.group(0).rstrip(".,;:!?")
        if url not in seen:
            seen.add(url)
            targets.append((url, None))

    truncated = len(targets) > MAX_LINKS
    results = []
    for url, shown in targets[:MAX_LINKS]:
        if re.match(r"(?i)(mailto|tel|javascript|data):", url):
            if url.lower().startswith(("javascript:", "data:")):
                findings.add("link_script_scheme", "link", "high",
                             "Link uses a script or data scheme",
                             "These links can run code instead of opening a page.",
                             _excerpt(url[:40]))
            continue
        results.append(_check_link(url, shown, findings))
    return results, truncated


def _decode(value: str | None) -> str:
    if not value:
        return ""
    try:
        return str(make_header(decode_header(value)))
    except Exception:
        return value


def _domain_of(address: str) -> str:
    return address.rsplit("@", 1)[-1].strip().lower().rstrip(">") if "@" in address else ""


def _check_headers(raw: str, findings: _Findings, notes: list[str]) -> tuple[dict, str]:
    """Returns (header summary, subject)."""
    summary = {"provided": True}
    try:
        msg = message_from_string(raw + "\n\n")
    except Exception:
        notes.append("The headers could not be parsed, so header checks were skipped.")
        return summary, ""

    def get(name: str) -> str:
        return _decode(msg.get(name))

    from_name, from_addr = parseaddr(get("From"))
    _, reply_addr = parseaddr(get("Reply-To"))
    _, return_addr = parseaddr(get("Return-Path"))
    from_domain = _domain_of(from_addr)

    summary.update(
        from_display_name=_excerpt(from_name) or None,
        from_address=from_addr or None,
        reply_to=reply_addr or None,
        return_path=return_addr or None,
    )

    if not from_addr:
        notes.append("No usable From header was found, so sender checks were skipped.")
        return summary, get("Subject")

    name_lower = from_name.lower()

    # Display name shows an address or domain that is not the real sender.
    claimed = {m.group(1).lower() for m in EMAIL_IN_TEXT_RE.finditer(from_name)}
    claimed |= {m.group(0).lower() for m in DOMAIN_IN_TEXT_RE.finditer(from_name)}
    for domain in claimed:
        if _registrable(domain) != _registrable(from_domain):
            findings.add("sender_name_domain_mismatch", "header", "high",
                         "Sender name shows a different address or domain",
                         "The name you see claims one origin; the actual address is another.",
                         _excerpt(f"{from_name} <{from_addr}>"))
            break

    # Display name claims a brand but the address belongs to someone else.
    reg = _registrable(from_domain) if from_domain else ""
    for brand, token in BRANDS.items():
        if re.search(rf"\b{re.escape(brand)}\b", name_lower):
            if reg and reg not in KNOWN_LEGIT and reg.split(".")[0] != token:
                findings.add("sender_brand_mismatch", "header", "high",
                             "Sender name claims a brand the address does not belong to",
                             "The display name is easy to fake; check the address domain.",
                             _excerpt(f"{from_name} <{from_addr}>"))
            break

    if from_domain in FREE_MAIL and OFFICIAL_WORDS_RE.search(from_name):
        findings.add("freemail_official_claim", "header", "medium",
                     "Official-sounding sender using a free email service",
                     "Organisations normally send from their own domain.",
                     _excerpt(f"{from_name} <{from_addr}>"))

    _domain_lookalike_findings(from_domain, "sender", findings, "header")

    reply_domain = _domain_of(reply_addr)
    if reply_domain and from_domain and _registrable(reply_domain) != _registrable(from_domain):
        findings.add("reply_to_mismatch", "header", "medium",
                     "Reply-To goes to a different domain than From",
                     "Replies would go somewhere other than the apparent sender.",
                     _excerpt(f"From {from_domain}, Reply-To {reply_domain}"))

    return_domain = _domain_of(return_addr)
    if return_domain and from_domain and _registrable(return_domain) != _registrable(from_domain):
        findings.add("return_path_mismatch", "header", "low",
                     "Return-Path domain differs from From",
                     "Common for legitimate bulk senders too, so this is only a weak signal.",
                     _excerpt(f"From {from_domain}, Return-Path {return_domain}"))

    # Authentication results are only read, never verified here.
    auth_text = " ".join(msg.get_all("Authentication-Results") or [])
    received_spf = get("Received-SPF")
    if not auth_text.strip() and not received_spf.strip():
        notes.append("The headers contain no Authentication-Results or Received-SPF line, "
                     "so SPF/DKIM/DMARC outcomes could not be read.")
    for name, pattern in AUTH_RE.items():
        found = pattern.search(auth_text)
        outcome = found.group(1).lower() if found else None
        if outcome is None and name == "spf" and received_spf.strip():
            outcome = re.match(r"\s*(\w+)", received_spf).group(1).lower()
        summary[name] = outcome
        if outcome in ("fail", "softfail", "permerror", "temperror", "none"):
            severity = "high" if outcome == "fail" and name in ("spf", "dmarc") else (
                "medium" if outcome in ("fail", "softfail") else "low")
            findings.add(f"auth_{name}_{outcome}", "header", severity,
                         f"{name.upper()} result reported as '{outcome}'",
                         "The receiving server reported that sender authentication did not pass.",
                         _excerpt(f"{name}={outcome}"))

    return summary, get("Subject")


# --------------------------------------------------------------------------
# Public entry point
# --------------------------------------------------------------------------


def analyze_email(text: str, headers: str | None = None) -> dict:
    findings = _Findings()
    notes: list[str] = []

    header_summary: dict = {"provided": False}
    subject = ""
    if headers:
        header_summary, subject = _check_headers(headers, findings, notes)
    else:
        notes.append("No headers were provided, so sender, Reply-To and "
                     "SPF/DKIM/DMARC checks were skipped.")

    _check_text(f"{subject}\n{text}" if subject else text, findings)
    links, truncated = _check_links(text, findings)
    if truncated:
        notes.append(f"Only the first {MAX_LINKS} links were checked.")
    if len(text) < 40:
        notes.append("The text is very short, so there is little to analyse.")

    evidence = findings.items()
    score = min(100, sum(item["points"] for item in evidence))
    level = "high" if score >= HIGH_FROM else "medium" if score >= MEDIUM_FROM else "low"

    summary = {
        "high": "Several strong phishing or social-engineering indicators were found. "
                "Treat this email as suspicious: do not click links, open attachments or "
                "reply with information until you have checked through an official channel "
                "you already trust.",
        "medium": "Some phishing or social-engineering indicators were found. Check the "
                  "sender and any request through an official channel before acting.",
        "low": "Few or no indicators were found by these rules. This does not mean the "
               "email is safe or genuine.",
    }[level]

    limitations = [
        "This is a rule-based check using fixed keyword, link and header rules. No machine-learning model is used or trained.",
        "The score adds up rule weights (low 5, medium 12, high 25, capped at 100). It is not a probability, and the thresholds have not been tuned or evaluated on a labelled dataset.",
        "Links are not opened and no domain reputation, age or blocklist is checked, so a harmless-looking link can still be malicious.",
        "Attachments are not scanned.",
        "Pasted headers can be edited. SPF, DKIM and DMARC are read from the text you paste, not verified here; they are only meaningful if added by your own receiving mail server.",
        "Keyword rules look for English wording only and can miss other languages or carefully written messages.",
        "Legitimate emails can trigger rules (false positives) and phishing can trigger none (false negatives).",
        "Registrable domains are estimated with a simple rule, not the full public-suffix list.",
    ] + notes

    return {
        "risk_level": level,
        "risk_score": score,
        "summary": summary,
        "evidence": evidence,
        "links": links,
        "header_analysis": header_summary,
        "limitations": limitations,
        "analyzer": {
            "method": "rule-based",
            "version": ANALYZER_VERSION,
            "ml_model": False,
            "score_note": "Sum of rule weights, capped at 100. Not a probability.",
            "medium_from": MEDIUM_FROM,
            "high_from": HIGH_FROM,
        },
    }
