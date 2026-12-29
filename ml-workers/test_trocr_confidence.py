import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from ocr.trocr import TrOCREngine


class FailingTorch:
    def softmax(self, _score, dim=-1):
        raise RuntimeError(f"softmax failed for dim {dim}")


class FakeProbability:
    def __init__(self, value):
        self.value = value

    def max(self):
        return self

    def item(self):
        return self.value


class FakeTorch:
    def softmax(self, score, dim=-1):
        return FakeProbability(score)


class TestTrOCRConfidence(unittest.TestCase):
    def engine_without_model(self):
        return TrOCREngine.__new__(TrOCREngine)

    def test_missing_generation_scores_are_low_confidence(self):
        engine = self.engine_without_model()

        self.assertEqual(engine._estimate_confidence(None), 0.0)
        self.assertEqual(engine._estimate_confidence([]), 0.0)

    def test_confidence_score_failures_are_not_fabricated_as_low_confidence(self):
        engine = self.engine_without_model()
        engine._torch = FailingTorch()

        with self.assertRaisesRegex(RuntimeError, "softmax failed for dim -1"):
            engine._estimate_confidence([object()])

    def test_generation_scores_average_token_probabilities(self):
        engine = self.engine_without_model()
        engine._torch = FakeTorch()

        self.assertAlmostEqual(engine._estimate_confidence([0.25, 0.75]), 0.5)


if __name__ == "__main__":
    unittest.main()
