import unittest
import sys
import logging
import tempfile
import threading
import time
import types
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import main


class TestWorkerOperationRegistry(unittest.TestCase):
    def setUp(self):
        with main.ACTIVE_OPERATIONS_LOCK:
            main.ACTIVE_OPERATIONS.clear()

    def tearDown(self):
        with main.ACTIVE_OPERATIONS_LOCK:
            main.ACTIVE_OPERATIONS.clear()

    def test_cancel_active_operation(self):
        operation = main.register_operation("unit-op-1", "ocr.process")

        self.assertEqual(operation.operation_id, "unit-op-1")
        self.assertFalse(operation.cancel_event.is_set())
        self.assertEqual(len(main.operation_snapshot()), 1)

        self.assertTrue(main.cancel_operation("unit-op-1"))
        self.assertTrue(operation.cancel_event.is_set())

        with self.assertRaises(main.OperationCancelled):
            main.raise_if_operation_cancelled("unit-op-1")

        main.unregister_operation("unit-op-1")
        self.assertFalse(main.cancel_operation("unit-op-1"))
        self.assertEqual(main.operation_snapshot(), [])

        with self.assertRaisesRegex(RuntimeError, "is not registered"):
            main.unregister_operation("unit-op-1")


class TestOcrDispatcherConcurrency(unittest.TestCase):
    def test_process_serializes_engine_load_and_inference(self):
        main.logger = logging.getLogger("nvc.ml.worker.test")
        dispatcher = main.OcrDispatcher()
        dispatcher._decode_image = lambda _image_bytes: np.zeros((2, 2, 3), dtype=np.uint8)

        active_sections = 0
        max_active_sections = 0
        section_lock = threading.Lock()

        def enter_serial_section():
            nonlocal active_sections, max_active_sections
            with section_lock:
                active_sections += 1
                max_active_sections = max(max_active_sections, active_sections)
            time.sleep(0.02)
            with section_lock:
                active_sections -= 1

        loaded_languages = []

        class FakeEngine:
            @staticmethod
            def process(_image, _language):
                enter_serial_section()
                return {
                    "text": "stub",
                    "confidence": 0.9,
                }

        def fake_ensure_engine_loaded(_engine, language):
            loaded_languages.append(language)
            enter_serial_section()
            return FakeEngine()

        dispatcher._ensure_engine_loaded = fake_ensure_engine_loaded

        with tempfile.TemporaryDirectory() as temp_dir:
            image_path = Path(temp_dir, "frame.png")
            image_path.write_bytes(b"stub")
            errors = []

            def run_process(index):
                operation_id = f"concurrent-op-{index}"
                main.register_operation(operation_id, "ocr.process")
                try:
                    dispatcher.process(
                        str(image_path),
                        "tesseract",
                        "eng",
                        operation_id,
                    )
                except Exception as error:
                    errors.append(error)
                finally:
                    main.unregister_operation(operation_id)

            threads = [
                threading.Thread(target=run_process, args=(index,))
                for index in range(2)
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()

        self.assertEqual(errors, [])
        self.assertEqual(max_active_sections, 1)
        self.assertEqual(loaded_languages, ["eng", "eng"])

    def test_process_requires_registered_operation(self):
        dispatcher = main.OcrDispatcher()

        with self.assertRaisesRegex(RuntimeError, "is not registered"):
            dispatcher.process("/tmp/missing.png", "tesseract", "eng", "missing-op")

    def test_process_preserves_frame_inspection_failures(self):
        main.logger = logging.getLogger("nvc.ml.worker.test")
        dispatcher = main.OcrDispatcher()
        operation_id = "frame-inspection-op"
        main.register_operation(operation_id, "ocr.process")
        try:
            with patch.object(Path, "stat", side_effect=PermissionError("frame denied")):
                with self.assertRaisesRegex(
                    ValueError,
                    "Image decode failed: frame denied",
                ):
                    dispatcher.process(
                        "/protected/frame.png",
                        "tesseract",
                        "eng",
                        operation_id,
                    )
        finally:
            main.unregister_operation(operation_id)

    def test_process_preserves_cancellation_at_decode_and_inference_boundaries(self):
        main.logger = logging.getLogger("nvc.ml.worker.test")

        with tempfile.TemporaryDirectory() as temp_dir:
            image_path = Path(temp_dir, "frame.png")
            image_path.write_bytes(b"stub")

            decode_operation = main.register_operation("decode-op", "ocr.process")
            decode_dispatcher = main.OcrDispatcher()

            def cancel_during_decode(_image_bytes):
                decode_operation.cancel_event.set()
                return np.zeros((2, 2, 3), dtype=np.uint8)

            decode_dispatcher._decode_image = cancel_during_decode
            try:
                with self.assertRaises(main.OperationCancelled):
                    decode_dispatcher.process(
                        str(image_path), "tesseract", "eng", "decode-op"
                    )
            finally:
                main.unregister_operation("decode-op")

            inference_operation = main.register_operation("inference-op", "ocr.process")
            inference_dispatcher = main.OcrDispatcher()
            inference_dispatcher._decode_image = lambda _image_bytes: np.zeros(
                (2, 2, 3), dtype=np.uint8
            )
            class CancellingEngine:
                @staticmethod
                def process(_image, _language):
                    inference_operation.cancel_event.set()
                    return {"text": "ignored", "confidence": 0.9}

            inference_dispatcher._ensure_engine_loaded = (
                lambda _engine, _language: CancellingEngine()
            )
            try:
                with self.assertRaises(main.OperationCancelled):
                    inference_dispatcher.process(
                        str(image_path), "tesseract", "eng", "inference-op"
                    )
            finally:
                main.unregister_operation("inference-op")

    def test_engine_loading_receives_the_current_request_language(self):
        main.logger = logging.getLogger("nvc.ml.worker.test")
        dispatcher = main.OcrDispatcher()
        paddle_module = types.ModuleType("ocr.paddleocr_engine")
        easy_module = types.ModuleType("ocr.easyocr_engine")
        initializations = []

        class FakePaddleOCREngine:
            def __init__(self, *, language, use_gpu):
                initializations.append(("paddleocr", language, use_gpu))

        class FakeEasyOCREngine:
            def __init__(self, *, language, use_gpu):
                initializations.append(("easyocr", language, use_gpu))

        paddle_module.PaddleOCREngine = FakePaddleOCREngine
        easy_module.EasyOCREngine = FakeEasyOCREngine

        with patch.dict(
            sys.modules,
            {
                "ocr.paddleocr_engine": paddle_module,
                "ocr.easyocr_engine": easy_module,
            },
        ):
            dispatcher._ensure_engine_loaded("paddleocr", "jpn")
            dispatcher._ensure_engine_loaded("easyocr", "fra")

        self.assertEqual(
            initializations,
            [
                ("paddleocr", "jpn", True),
                ("easyocr", "fra", True),
            ],
        )

    def test_neural_adapters_initialize_and_switch_exact_languages(self):
        from ocr import easyocr_engine, paddleocr_engine

        paddle_dependency = types.ModuleType("paddleocr")
        easy_dependency = types.ModuleType("easyocr")
        paddle_initializations = []
        easy_initializations = []

        class FakePaddleOCR:
            def __init__(self, **kwargs):
                paddle_initializations.append(kwargs)

        class FakeEasyReader:
            def __init__(self, languages, **kwargs):
                easy_initializations.append((languages, kwargs))

        paddle_dependency.PaddleOCR = FakePaddleOCR
        easy_dependency.Reader = FakeEasyReader

        def runtime_language(_engine, language, _manifest):
            return {"eng": "en", "jpn": "ja"}[language]

        with (
            patch.dict(
                sys.modules,
                {"paddleocr": paddle_dependency, "easyocr": easy_dependency},
            ),
            patch.object(
                paddleocr_engine,
                "require_engine_model_paths",
                return_value={
                    "detector": Path("/models/paddle/det"),
                    "recognizer": Path("/models/paddle/rec"),
                },
            ),
            patch.object(
                paddleocr_engine,
                "engine_supported_languages",
                return_value={"eng", "jpn"},
            ),
            patch.object(
                paddleocr_engine,
                "engine_runtime_language",
                side_effect=runtime_language,
            ),
            patch.object(
                easyocr_engine,
                "require_engine_model_paths",
                return_value={"model_storage": Path("/models/easyocr")},
            ),
            patch.object(
                easyocr_engine,
                "engine_supported_languages",
                return_value={"eng", "jpn"},
            ),
            patch.object(
                easyocr_engine,
                "engine_runtime_language",
                side_effect=runtime_language,
            ),
        ):
            paddle = paddleocr_engine.PaddleOCREngine(
                language="jpn", use_gpu=False
            )
            paddle._ensure_language("eng")
            easy = easyocr_engine.EasyOCREngine(language="jpn", use_gpu=False)
            easy._ensure_languages("eng")

        self.assertEqual(
            [initialization["lang"] for initialization in paddle_initializations],
            ["ja", "en"],
        )
        self.assertEqual(
            [languages for languages, _kwargs in easy_initializations],
            [["ja"], ["en"]],
        )

    def test_ocr_result_schema_is_exact_and_confidence_is_strict(self):
        validated = main.OcrDispatcher._validate_ocr_result({
            "text": "subtitle",
            "confidence": np.float32(0.75),
        })
        self.assertEqual(validated, {"text": "subtitle", "confidence": 0.75})

        invalid_results = [
            None,
            {"text": "subtitle"},
            {"text": "subtitle", "confidence": 0.75, "engine": "tesseract"},
            {"text": 7, "confidence": 0.75},
            {"text": "subtitle", "confidence": True},
            {"text": "subtitle", "confidence": float("nan")},
            {"text": "subtitle", "confidence": -0.01},
            {"text": "subtitle", "confidence": 1.01},
        ]
        for result in invalid_results:
            with self.subTest(result=result):
                with self.assertRaises((TypeError, ValueError)):
                    main.OcrDispatcher._validate_ocr_result(result)


if __name__ == "__main__":
    unittest.main()
