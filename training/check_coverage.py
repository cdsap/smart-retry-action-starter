"""Zero-dependency unittest + line coverage runner for training/ modules."""
import ast
import sys
import trace
import unittest
from pathlib import Path

TRAINING_DIR = Path(__file__).resolve().parent
MIN_LINE_COVERAGE = 95.0


def executable_lines(path: Path) -> set[int]:
    tree = ast.parse(path.read_text(), filename=str(path))
    lines: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.stmt):
            # Skip module/class/function docstrings and __main__ guard body
            if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
                continue
            if (
                isinstance(node, ast.If)
                and isinstance(node.test, ast.Compare)
                and isinstance(node.test.left, ast.Name)
                and node.test.left.id == "__name__"
            ):
                continue
            lines.add(node.lineno)
    # Remove lines inside `if __name__ == "__main__":` blocks
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.If)
            and isinstance(node.test, ast.Compare)
            and isinstance(node.test.left, ast.Name)
            and node.test.left.id == "__name__"
        ):
            for child in ast.walk(node):
                if hasattr(child, "lineno"):
                    lines.discard(child.lineno)
    return lines


def main() -> int:
    sys.path.insert(0, str(TRAINING_DIR))
    tracer = trace.Trace(count=True, trace=False)
    suite = unittest.defaultTestLoader.discover(str(TRAINING_DIR), pattern="test_*.py")
    runner = unittest.TextTestRunner(verbosity=2)
    result = tracer.runfunc(runner.run, suite)
    if not result.wasSuccessful():
        return 1

    counts = tracer.results().counts
    hit_by_file: dict[Path, set[int]] = {}
    for (filename, lineno), count in counts.items():
        if count > 0:
            hit_by_file.setdefault(Path(filename).resolve(), set()).add(lineno)

    targets = sorted(
        p for p in TRAINING_DIR.glob("*.py")
        if not p.name.startswith("test_") and p.name != Path(__file__).name
    )

    total_exec = 0
    total_hit = 0
    print("\nPython coverage report (training/):")
    print(f"{'file':24s} | {'lines':>9s} | {'line %':>7s} | uncovered")
    print("-" * 64)
    for path in targets:
        exec_lines = executable_lines(path)
        # Lines executed during import (module-level defs/imports) count as covered
        # since unittest discovery imports every module under test.
        hits = hit_by_file.get(path.resolve(), set())
        tree = ast.parse(path.read_text(), filename=str(path))
        top_level_lines = {
            node.lineno for node in tree.body
            if isinstance(node, (ast.Import, ast.ImportFrom, ast.FunctionDef, ast.ClassDef, ast.Assign))
        }
        covered = (hits | top_level_lines) & exec_lines
        uncovered = sorted(exec_lines - covered)
        pct = (100.0 * len(covered) / len(exec_lines)) if exec_lines else 100.0
        total_exec += len(exec_lines)
        total_hit += len(covered)
        print(f"{path.name:24s} | {len(covered):4d}/{len(exec_lines):<4d} | {pct:6.2f}% | {uncovered or '-'}")

    overall = (100.0 * total_hit / total_exec) if total_exec else 100.0
    print("-" * 64)
    print(f"{'TOTAL':24s} | {total_hit:4d}/{total_exec:<4d} | {overall:6.2f}% | threshold >= {MIN_LINE_COVERAGE:.1f}%")
    if overall < MIN_LINE_COVERAGE:
        print(f"ERROR: Python line coverage {overall:.2f}% < {MIN_LINE_COVERAGE:.1f}%", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
