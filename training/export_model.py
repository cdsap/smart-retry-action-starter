"""Export a fitted binary sklearn pipeline in memory, without pickle."""
import json
import math
from pathlib import Path

def artifact(pipeline, threshold, model_version):
    vectorizer = pipeline.named_steps["tfidf"]
    classifier = pipeline.named_steps["classifier"]
    if classifier.classes_.tolist() != [0,1]:
        raise ValueError("Unexpected class order")
    vocab = {str(k):int(v) for k,v in vectorizer.vocabulary_.items()}
    idf = vectorizer.idf_.tolist()
    weights = classifier.coef_[0].tolist()
    intercept = float(classifier.intercept_[0])
    if not 0.5 <= threshold <= 1 or not 0 < len(vocab) <= 2000 or sorted(vocab.values()) != list(range(len(vocab))) or len(idf) != len(vocab) or len(weights) != len(vocab):
        raise ValueError("Invalid model dimensions or threshold")
    if not all(math.isfinite(x) for x in [*idf,*weights,intercept]) or any(x <= 0 for x in idf):
        raise ValueError("Invalid numeric model values")
    return {"schema_version":1,"model_version":model_version,"preprocessing_version":1,
            "positive_class":1,"vocabulary":vocab,"idf":idf,"weights":weights,
            "intercept":intercept,"threshold":threshold,"ngram_range":[1,2],
            "sublinear_tf":True,"norm":"l2"}

def export(pipeline, threshold, model_version, path: Path):
    data = json.dumps(artifact(pipeline,threshold,model_version),sort_keys=True,separators=(",",":"),allow_nan=False)
    if len(data.encode()) > 250_000:
        raise ValueError("Model exceeds size budget")
    with path.open("x") as out:
        out.write(data + "\n")
