import re

PREPROCESSING_VERSION = 1

def tokenize(text):
    return re.findall(r"[a-z0-9_]+", text.lower())

def normalize(text):
    if len(text) > 65536 or not text.isascii() and text:
        return None
    text = re.sub(r"\x1b\[[0-9;]*m", "", text)
    text = re.sub(r"^\d{4}-\d{2}-\d{2}T\S+\s+", "", text, flags=re.M)
    text = re.sub(r"https?://[^\s/@]+:[^\s/@]+@", "https://redacted@", text, flags=re.I)
    text = re.sub(r"\b(?:gh[pousr]_[a-z0-9]+|github_pat_[a-z0-9_]+)\b", "redacted", text, flags=re.I)
    text = re.sub(r"\b(?:token|password|secret|authorization)\s*[:=]\s*[^\r\n]+", "redacted", text, flags=re.I)
    return text.strip()
