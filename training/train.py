"""Train on explicitly separated, reviewed datasets; never load untrusted pickles."""
import argparse
import json
from pathlib import Path
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from sklearn.metrics import confusion_matrix, precision_score, recall_score
from preprocessing import normalize

def load(path):
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    for r in rows:
        if r.get("reviewed") is not True or r.get("redaction_reviewed") is not True or r.get("label") not in ("retryable", "non_retryable") or r.get("synthetic") is not False:
            raise ValueError("Only reviewed real samples accepted")
        if not normalize(r["excerpt"]) or not r.get("failure_family"):
            raise ValueError("Missing usable excerpt or failure family")
    return rows

def fit(rows):
    model = Pipeline([("tfidf", TfidfVectorizer(token_pattern=r"[a-z0-9_]+", ngram_range=(1,2), max_features=2000, min_df=2, sublinear_tf=True)), ("classifier", LogisticRegression(C=1, max_iter=1000, random_state=42))])
    model.fit([normalize(r["excerpt"]) for r in rows], [int(r["label"] == "retryable") for r in rows])
    return model

def metrics(y, predictions):
    return {"precision": precision_score(y,predictions,zero_division=0), "recall": recall_score(y,predictions,zero_division=0), "confusion_matrix": confusion_matrix(y,predictions,labels=[0,1]).tolist(), "predicted_positive": int(sum(predictions))}

def evaluate(model, rows, threshold):
    y = [int(r["label"] == "retryable") for r in rows]
    scores = model.predict_proba([normalize(r["excerpt"]) for r in rows])[:,1]
    return metrics(y, scores >= threshold)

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

def main():
    parser = argparse.ArgumentParser()
    for name in ("train","validation","test"):
        parser.add_argument(name,type=Path)
    args = parser.parse_args()
    train, validation, test = [load(p) for p in (args.train,args.validation,args.test)]
    check_split(train,validation,test)
    model = fit(train)
    candidates = [(t,evaluate(model,validation,t)) for t in (.8,.85,.9,.95,.98,.99)]
    eligible = [(t,m) for t,m in candidates if m["precision"] >= .98 and m["predicted_positive"] >= 10]
    if not eligible:
        print(json.dumps({"decision":"abstain","validation":candidates}))
        return
    threshold, validation_metrics = max(eligible,key=lambda pair: (pair[1]["recall"],pair[0]))
    print(json.dumps({"threshold":threshold,"validation":validation_metrics,"test":evaluate(model,test,threshold),"auto_retry_approved":False},indent=2))

if __name__ == "__main__":
    main()
