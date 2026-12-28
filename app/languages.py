"""15 major languages used in India (BCP-47 codes for Sarvam APIs)."""

LANGUAGES = [
    {"code": "en-IN", "name": "English", "native": "English (India)"},
    {"code": "hi-IN", "name": "Hindi", "native": "हिन्दी"},
    {"code": "bn-IN", "name": "Bengali", "native": "বাংলা"},
    {"code": "mr-IN", "name": "Marathi", "native": "मराठी"},
    {"code": "te-IN", "name": "Telugu", "native": "తెలుగు"},
    {"code": "ta-IN", "name": "Tamil", "native": "தமிழ்"},
    {"code": "gu-IN", "name": "Gujarati", "native": "ગુજરાતી"},
    {"code": "ur-IN", "name": "Urdu", "native": "اردو"},
    {"code": "kn-IN", "name": "Kannada", "native": "ಕನ್ನಡ"},
    {"code": "od-IN", "name": "Odia", "native": "ଓଡ଼ିଆ"},
    {"code": "ml-IN", "name": "Malayalam", "native": "മലയാളം"},
    {"code": "pa-IN", "name": "Punjabi", "native": "ਪੰਜਾਬੀ"},
    {"code": "as-IN", "name": "Assamese", "native": "অসমীয়া"},
    {"code": "kok-IN", "name": "Konkani", "native": "कोंकणी"},
    {"code": "sa-IN", "name": "Sanskrit", "native": "संस्कृतम्"},
]

LANGUAGE_CODES = {item["code"] for item in LANGUAGES}
LANGUAGE_NAMES = {item["code"]: item["name"] for item in LANGUAGES}


def normalize_lang(code: str | None) -> str:
    if code and code in LANGUAGE_CODES:
        return code
    return "en-IN"


def lang_name(code: str | None) -> str:
    return LANGUAGE_NAMES.get(code or "en-IN", "English")
