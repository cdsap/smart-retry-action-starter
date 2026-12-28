"""Export a fitted binary sklearn pipeline in memory, without pickle."""
import json
import math
from pathlib import Path

def _validate_meta_value(value):
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("Metadata float values must be finite")
        return value
    if isinstance(value, list):
        return [_validate_meta_value(item) for item in value]
    if isinstance(value, dict):
        return _validate_metadata(value)
    raise ValueError("Metadata values must be JSON-safe")

def _validate_metadata(metadata):
    if not isinstance(metadata, dict):
        raise ValueError("Metadata must be a dict")
    cleaned = {}
    for key in sorted(metadata):
        if not isinstance(key, str) or not key:
            raise ValueError("Metadata keys must be non-empty strings")
        cleaned[key] = _validate_meta_value(metadata[key])
    return cleaned

def artifact(pipeline, threshold, model_version, metadata=None):
    vectorizer = pipeline.named_steps["tfidf"]
    classifier = pipeline.named_steps["classifier"]
    if classifier.classes_.tolist() != [0,1]:
        raise ValueError("Unexpected class order")
    vocab = dict(sorted((str(k), int(v)) for k, v in vectorizer.vocabulary_.items()))
    idf = vectorizer.idf_.tolist()
    weights = classifier.coef_[0].tolist()
    intercept = float(classifier.intercept_[0])
    if not 0.5 <= threshold <= 1 or not 0 < len(vocab) <= 2000 or sorted(vocab.values()) != list(range(len(vocab))) or len(idf) != len(vocab) or len(weights) != len(vocab):
        raise ValueError("Invalid model dimensions or threshold")
    if not all(math.isfinite(x) for x in [*idf,*weights,intercept]) or any(x <= 0 for x in idf):
        raise ValueError("Invalid numeric model values")
    payload = {"schema_version":1,"model_version":model_version,"preprocessing_version":1,
               "positive_class":1,"vocabulary":vocab,"idf":idf,"weights":weights,
               "intercept":intercept,"threshold":threshold,"ngram_range":[1,2],
               "sublinear_tf":True,"norm":"l2"}
    if metadata is not None:
        payload["metadata"] = _validate_metadata(metadata)
    return payload

def export(pipeline, threshold, model_version, path: Path, metadata=None):
    data = json.dumps(artifact(pipeline,threshold,model_version,metadata=metadata),sort_keys=True,separators=(",",":"),allow_nan=False)
    if len(data.encode("utf-8")) > 250_000:
        raise ValueError("Model exceeds size budget")
    with path.open("x", encoding="utf-8") as out:
        out.write(data + "\n")
