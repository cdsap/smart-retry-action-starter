"""Train on explicitly separated, reviewed datasets; never load untrusted pickles."""
import argparse
import json
import math
import re
from pathlib import Path
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from sklearn.metrics import confusion_matrix, precision_score, recall_score
from preprocessing import normalize
from export_model import export

DEPENDENCY_HOSTS = (
    "repo.maven.apache.org",
    "repo1.maven.org",
    "plugins.gradle.org",
    "services.gradle.org",
    "dl.google.com",
)
DEPENDENCY_HOST_RE = re.compile(
    r"(?<![a-z0-9.-])(?:" + "|".join(re.escape(h) for h in DEPENDENCY_HOSTS) + r")(?![a-z0-9.-])",
    re.I,
)
HTTP_429_RE = re.compile(
    r"(?:\bhttp(?:/\d(?:\.\d)?)?\s+429\b|\b(?:status|response)(?:\s+code)?\s*[:=]?\s*429\b|\b429\s+too\s+many\s+requests\b)",
    re.I,
)

def load(path):
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    for r in rows:
        if r.get("reviewed") is not True or r.get("redaction_reviewed") is not True or r.get("label") not in ("retryable", "non_retryable") or r.get("synthetic") is not False:
            raise ValueError("Only reviewed real samples accepted")
        if not normalize(r["excerpt"]) or not r.get("failure_family"):
            raise ValueError("Missing usable excerpt or failure family")
    return rows

def fit(rows, class_weight=None):
    model = Pipeline([
        ("tfidf", TfidfVectorizer(token_pattern=r"[a-z0-9_]+", ngram_range=(1,2), max_features=2000, min_df=2, sublinear_tf=True)),
        ("classifier", LogisticRegression(C=1, max_iter=1000, random_state=42, class_weight=class_weight)),
    ])
    model.fit([normalize(r["excerpt"]) for r in rows], [int(r["label"] == "retryable") for r in rows])
    return model

def metrics(y, predictions):
    return {"precision": precision_score(y,predictions,zero_division=0), "recall": recall_score(y,predictions,zero_division=0), "confusion_matrix": confusion_matrix(y,predictions,labels=[0,1]).tolist(), "predicted_positive": int(sum(predictions))}

def evaluate(model, rows, threshold):
    y = [int(r["label"] == "retryable") for r in rows]
    scores = model.predict_proba([normalize(r["excerpt"]) for r in rows])[:,1]
    return metrics(y, scores >= threshold)

def baseline_predict(excerpt):
    text = normalize(excerpt)
    if not text:
        return False
    return bool(DEPENDENCY_HOST_RE.search(text) and HTTP_429_RE.search(text))

def evaluate_baseline(rows):
    y = [int(r["label"] == "retryable") for r in rows]
    predictions = [baseline_predict(r["excerpt"]) for r in rows]
    return metrics(y, predictions)

def per_family_metrics(rows, predictions):
    if len(rows) != len(predictions):
        raise ValueError("Rows and predictions length mismatch")
    grouped = {}
    for row, pred in zip(rows, predictions):
        family = row["failure_family"]
        grouped.setdefault(family, ([], []))
        grouped[family][0].append(int(row["label"] == "retryable"))
        grouped[family][1].append(bool(pred))
    return {
        family: {**metrics(y_fam, pred_fam), "count": len(y_fam)}
        for family, (y_fam, pred_fam) in sorted(grouped.items())
    }

def wilson_ci(successes, total, z=1.959963984540054):
    if total < 0 or successes < 0 or successes > total:
        raise ValueError("Invalid counts for Wilson CI")
    if total == 0:
        return {"low": 0.0, "high": 0.0}
    p = successes / total
    z2 = z * z
    denom = 1.0 + z2 / total
    center = (p + z2 / (2.0 * total)) / denom
    margin = (z * math.sqrt((p * (1.0 - p) + z2 / (4.0 * total)) / total)) / denom
    return {"low": max(0.0, center - margin), "high": min(1.0, center + margin)}

def check_split(train, validation, test):
    seen_runs, seen_text = set(), set()
    for rows in (train, validation, test):
        runs = {(r["repository"],r["run_id"]) for r in rows}
        texts = {normalize(r["excerpt"]) for r in rows}
        if not rows or seen_runs & runs or seen_text & texts:
            raise ValueError("Empty split or overlapping runs/excerpts")
        seen_runs |= runs
        seen_text |= texts
        if len({r["label"] for r in rows}) != 2:
            raise ValueError("Both classes required in each split")

def select_model(train, validation, thresholds=(.8, .85, .9, .95, .98, .99)):
    comparison = {}
    eligible = []
    for cw in (None, "balanced"):
        key = "unweighted" if cw is None else cw
        model = fit(train, class_weight=cw)
        candidates = [(t, evaluate(model, validation, t)) for t in thresholds]
        comparison[key] = candidates
        for t, m in candidates:
            if m["precision"] >= .98 and m["predicted_positive"] >= 10:
                eligible.append((m["recall"], t, cw is None, key, cw, model, m))
    if not eligible:
        return None, None, None, None, comparison
    _, threshold, _, key, cw, model, validation_metrics = max(eligible, key=lambda item: item[:3])
    return model, cw, threshold, validation_metrics, comparison

def main():
    parser = argparse.ArgumentParser()
    for name in ("train","validation","test"):
        parser.add_argument(name,type=Path)
    parser.add_argument("--export-out", type=Path)
    parser.add_argument("--model-version", default="v0.1.0")
    args = parser.parse_args()
    train, validation, test = [load(p) for p in (args.train,args.validation,args.test)]
    check_split(train,validation,test)
    model, cw, threshold, validation_metrics, comparison = select_model(train, validation)
    if model is None:
        print(json.dumps({"decision":"abstain","baseline":evaluate_baseline(test),"comparison":comparison}))
        return
    test_y = [int(r["label"] == "retryable") for r in test]
    test_scores = model.predict_proba([normalize(r["excerpt"]) for r in test])[:,1]
    test_preds = [bool(s >= threshold) for s in test_scores]
    test_metrics = metrics(test_y, test_preds)
    tp = test_metrics["confusion_matrix"][1][1]
    if args.export_out:
        args.export_out.parent.mkdir(parents=True, exist_ok=True)
        metadata = {"class_weight": "unweighted" if cw is None else cw, "feature_count": len(model.named_steps["tfidf"].vocabulary_)}
        export(model, threshold, args.model_version, args.export_out, metadata=metadata)
    print(json.dumps({
        "class_weight": cw,
        "threshold": threshold,
        "model_version": args.model_version,
        "validation": validation_metrics,
        "test": test_metrics,
        "baseline": evaluate_baseline(test),
        "per_family": per_family_metrics(test, test_preds),
        "precision_ci_95": wilson_ci(tp, test_metrics["predicted_positive"]),
        "comparison": comparison,
        "auto_retry_approved": False,
    }, indent=2))

if __name__ == "__main__":
    main()
