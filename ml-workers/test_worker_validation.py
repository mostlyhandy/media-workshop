import copy
import io
import logging
import os
import tempfile
import unittest
import sys
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
import main
import worker_protocol_manifest as protocol_manifest


class TestWorkerManifestValidation(unittest.TestCase):
    def setUp(self):
        self.handler = object.__new__(main.LineJsonRpcRequestHandler)
        main.logger = logging.getLogger("nvc.ml.worker.validation-test")

    def test_checked_in_worker_protocol_manifest_is_exact(self):
        protocol_manifest.validate_worker_protocol_manifest(
            copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST),
            main.MODEL_ASSET_MANIFEST,
        )

    def test_worker_protocol_version_and_limits_reject_numeric_coercion(self):
        for version in ("1", True, 1.0):
            with self.subTest(version=version):
                manifest = copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST)
                manifest["protocol_version"] = version
                with self.assertRaisesRegex(
                    protocol_manifest.WorkerProtocolManifestError,
                    "exact integer 1",
                ):
                    protocol_manifest.validate_worker_protocol_manifest(
                        manifest, main.MODEL_ASSET_MANIFEST
                    )

        for value in ("10485760", True, 10485760.0, 0, -1):
            with self.subTest(limit=value):
                manifest = copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST)
                manifest["limits"]["max_request_bytes"] = value
                with self.assertRaisesRegex(
                    protocol_manifest.WorkerProtocolManifestError,
                    "positive integer",
                ):
                    protocol_manifest.validate_worker_protocol_manifest(
                        manifest, main.MODEL_ASSET_MANIFEST
                    )

    def test_worker_protocol_method_schema_is_required_and_exact(self):
        for mutation in ("string_operation", "missing_operation", "unknown_field"):
            with self.subTest(mutation=mutation):
                manifest = copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST)
                method = manifest["methods"][0]
                if mutation == "string_operation":
                    method["operation"] = "false"
                elif mutation == "missing_operation":
                    del method["operation"]
                else:
                    method["legacy"] = True
                with self.assertRaises(protocol_manifest.WorkerProtocolManifestError):
                    protocol_manifest.validate_worker_protocol_manifest(
                        manifest, main.MODEL_ASSET_MANIFEST
                    )

        manifest = copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST)
        operation = next(method for method in manifest["methods"] if method["operation"])
        operation["required_params"].remove("operation_id")
        with self.assertRaisesRegex(
            protocol_manifest.WorkerProtocolManifestError,
            "must require operation_id",
        ):
            protocol_manifest.validate_worker_protocol_manifest(
                manifest, main.MODEL_ASSET_MANIFEST
            )

    def test_worker_protocol_rejects_unknown_and_missing_schema_fields(self):
        mutations = []
        unknown_top = copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST)
        unknown_top["legacy"] = True
        mutations.append(unknown_top)
        unknown_engine = copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST)
        unknown_engine["engines"][0]["legacy"] = True
        mutations.append(unknown_engine)
        missing_binary = copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST)
        del missing_binary["engines"][0]["binary"]
        mutations.append(missing_binary)

        for manifest in mutations:
            with self.subTest(manifest=manifest):
                with self.assertRaises(protocol_manifest.WorkerProtocolManifestError):
                    protocol_manifest.validate_worker_protocol_manifest(
                        manifest, main.MODEL_ASSET_MANIFEST
                    )

    def test_worker_protocol_engine_and_policy_catalogs_are_exact(self):
        no_default = copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST)
        for engine in no_default["engines"]:
            engine["default_engine"] = False
        with self.assertRaisesRegex(
            protocol_manifest.WorkerProtocolManifestError,
            "exactly one default",
        ):
            protocol_manifest.validate_worker_protocol_manifest(
                no_default, main.MODEL_ASSET_MANIFEST
            )

        duplicate_order = copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST)
        duplicate_order["ocr_policy"]["default_primary_order"].append(
            duplicate_order["ocr_policy"]["default_primary_order"][0]
        )
        with self.assertRaisesRegex(
            protocol_manifest.WorkerProtocolManifestError,
            "duplicates",
        ):
            protocol_manifest.validate_worker_protocol_manifest(
                duplicate_order, main.MODEL_ASSET_MANIFEST
            )

        missing_escalation = copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST)
        missing_escalation["ocr_policy"]["escalation_order_by_primary"].pop(
            "tesseract"
        )
        with self.assertRaisesRegex(
            protocol_manifest.WorkerProtocolManifestError,
            "every OCR engine exactly",
        ):
            protocol_manifest.validate_worker_protocol_manifest(
                missing_escalation, main.MODEL_ASSET_MANIFEST
            )

    def test_worker_protocol_engines_match_validated_model_asset_manifest(self):
        model_assets = copy.deepcopy(main.MODEL_ASSET_MANIFEST)
        model_assets["engines"]["legacy"] = copy.deepcopy(
            model_assets["engines"]["tesseract"]
        )

        with self.assertRaisesRegex(
            protocol_manifest.WorkerProtocolManifestError,
            "do not match model asset engines",
        ):
            protocol_manifest.validate_worker_protocol_manifest(
                copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST),
                model_assets,
            )

        unknown_protocol_engine = copy.deepcopy(main.WORKER_PROTOCOL_MANIFEST)
        unknown_protocol_engine["engines"][0]["engine"] = "legacy"
        with self.assertRaisesRegex(
            protocol_manifest.WorkerProtocolManifestError,
            "legacy is not present in the model asset manifest",
        ):
            protocol_manifest.validate_worker_protocol_manifest(
                unknown_protocol_engine, main.MODEL_ASSET_MANIFEST
            )

    def test_registered_worker_methods_match_manifest_exactly(self):
        methods = {name: lambda: None for name in main.SUPPORTED_WORKER_METHODS}
        main.validate_registered_worker_methods(methods)

        missing = dict(methods)
        missing.pop("ping")
        with self.assertRaisesRegex(RuntimeError, "missing method"):
            main.validate_registered_worker_methods(missing)

        non_callable = dict(methods)
        non_callable["ping"] = None
        with self.assertRaisesRegex(RuntimeError, "not callable"):
            main.validate_registered_worker_methods(non_callable)

    def test_worker_socket_binding_requires_rust_owned_path_preparation(self):
        dispatcher = object()
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            occupied_path = root / "occupied.sock"
            occupied_path.write_bytes(b"owned by the supervisor")

            with self.assertRaises(OSError):
                main.create_unix_socket_server(str(occupied_path), dispatcher)
            self.assertEqual(
                occupied_path.read_bytes(),
                b"owned by the supervisor",
            )

            missing_parent = root / "missing" / "worker.sock"
            with self.assertRaises(OSError):
                main.create_unix_socket_server(str(missing_parent), dispatcher)
            self.assertFalse(missing_parent.parent.exists())

    def test_closing_worker_server_leaves_socket_cleanup_to_rust(self):
        dispatcher = object()
        with tempfile.TemporaryDirectory() as temp_dir:
            socket_path = Path(temp_dir) / "worker.sock"
            worker_server = main.create_unix_socket_server(
                str(socket_path), dispatcher
            )
            try:
                self.assertTrue(socket_path.exists())
            finally:
                worker_server.server_close()

            self.assertTrue(socket_path.exists())
            socket_path.unlink()

    def test_ocr_implementation_registry_matches_manifest_exactly(self):
        main.validate_ocr_engine_factories(
            main.OCR_ENGINE_FACTORIES,
            main.ENGINE_MANIFESTS,
        )

        missing = dict(main.OCR_ENGINE_FACTORIES)
        missing.pop("tesseract")
        with self.assertRaisesRegex(RuntimeError, "missing=\\['tesseract'\\]"):
            main.validate_ocr_engine_factories(missing, main.ENGINE_MANIFESTS)

        unknown = dict(main.OCR_ENGINE_FACTORIES)
        unknown["legacy"] = lambda _language: None
        with self.assertRaisesRegex(RuntimeError, "unknown=\\['legacy'\\]"):
            main.validate_ocr_engine_factories(unknown, main.ENGINE_MANIFESTS)

        non_callable = dict(main.OCR_ENGINE_FACTORIES)
        non_callable["tesseract"] = None
        with self.assertRaisesRegex(RuntimeError, "tesseract is not callable"):
            main.validate_ocr_engine_factories(non_callable, main.ENGINE_MANIFESTS)

    def test_capabilities_are_manifest_backed(self):
        payload = main.worker_capability_payload()
        manifest = main.WORKER_PROTOCOL_MANIFEST

        self.assertEqual(
            payload["protocol_version"],
            manifest["protocol_version"],
        )
        self.assertEqual(
            payload["methods"],
            [method["name"] for method in manifest["methods"]],
        )
        self.assertEqual(payload["limits"], manifest["limits"])
        self.assertEqual(
            [engine["engine"] for engine in payload["engines"]],
            [engine["engine"] for engine in manifest["engines"]],
        )
        for capability, engine_manifest in zip(
            payload["engines"], manifest["engines"], strict=True
        ):
            for field in (
                "label",
                "gpu_accelerated",
                "default_engine",
                "recommended_use",
            ):
                self.assertEqual(capability[field], engine_manifest[field])
            self.assertEqual(
                capability["supported_languages"],
                sorted(set(capability["supported_languages"])),
            )
            if capability["available"]:
                self.assertIsNone(capability["unavailable_reason"])
                self.assertTrue(capability["supported_languages"])
            else:
                self.assertIsInstance(capability["unavailable_reason"], str)
                self.assertTrue(capability["unavailable_reason"].strip())
                self.assertEqual(capability["supported_languages"], [])

    def test_capabilities_reject_inconsistent_availability_reasons(self):
        with patch.object(main, "_engine_availability", return_value=(False, None)):
            with self.assertRaisesRegex(RuntimeError, "without an exact reason"):
                main.worker_capability_payload()

        with patch.object(
            main,
            "_engine_availability",
            return_value=(True, "stale failure"),
        ):
            with patch.object(main, "_tesseract_installed_languages", return_value={"eng"}):
                with self.assertRaisesRegex(RuntimeError, "with an unavailable reason"):
                    main.worker_capability_payload()

    def test_neural_capability_languages_are_local_asset_backed(self):
        with patch.dict(os.environ, {}, clear=True):
            engines = {
                engine["engine"]: engine
                for engine in main.worker_capability_payload()["engines"]
            }

        for engine in ("paddleocr", "easyocr", "trocr"):
            self.assertFalse(engines[engine]["available"])
            self.assertEqual(engines[engine]["supported_languages"], [])

    def test_optional_neural_engines_require_local_model_assets(self):
        with patch.dict(os.environ, {}, clear=True):
            available, reason = main._engine_availability(
                {
                    "engine": "paddleocr",
                    "python_modules": [],
                    "binary": None,
                }
            )

        self.assertFalse(available)
        self.assertIn("NVC_OCR_MODEL_DIR is not set", reason)

    def test_system_engines_do_not_require_local_model_assets(self):
        with patch.dict(os.environ, {}, clear=True):
            available, reason = main._engine_availability(
                {
                    "engine": "tesseract",
                    "python_modules": [],
                    "binary": None,
                }
            )

        self.assertTrue(available)
        self.assertIsNone(reason)

    def test_tesseract_binary_prefers_packaged_env(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            binary = Path(temp_dir) / "tesseract"
            binary.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")

            with patch.dict(
                os.environ,
                {"NVC_TESSERACT_BIN": str(binary)},
                clear=True,
            ):
                self.assertEqual(main._configured_binary("tesseract"), str(binary))

    def test_tesseract_binary_requires_an_exact_backend_configuration(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(main._configured_binary("tesseract"))

        with patch.dict(
            os.environ,
            {"NVC_TESSERACT_BIN": ""},
            clear=True,
        ):
            with self.assertRaisesRegex(
                RuntimeError,
                "NVC_TESSERACT_BIN must not be empty",
            ):
                main._configured_binary("tesseract")

        with patch.dict(
            os.environ,
            {"NVC_TESSERACT_BIN": "relative/tesseract"},
            clear=True,
        ):
            with self.assertRaisesRegex(
                RuntimeError,
                "NVC_TESSERACT_BIN must be an exact absolute file path",
            ):
                main._configured_binary("tesseract")

        with self.assertRaisesRegex(
            RuntimeError,
            "Worker manifest references unsupported executable: imaginary-ocr",
        ):
            main._configured_binary("imaginary-ocr")

    def test_tesseract_language_discovery_preserves_inspection_failures(self):
        with (
            patch.object(main, "_configured_binary", return_value="/tools/tesseract"),
            patch.object(
                main.subprocess,
                "run",
                side_effect=TimeoutError("language probe timed out"),
            ),
        ):
            with self.assertRaisesRegex(
                RuntimeError,
                "Failed to inspect Tesseract languages: language probe timed out",
            ):
                main._tesseract_installed_languages()

        def availability(manifest):
            if manifest["engine"] == "tesseract":
                return True, None
            return False, "neural model assets are not provisioned"

        with (
            patch.object(main, "_engine_availability", side_effect=availability),
            patch.object(
                main,
                "_tesseract_installed_languages",
                side_effect=RuntimeError("tessdata inspection failed exactly"),
            ),
        ):
            payload = main.worker_capability_payload()

        tesseract = next(
            engine for engine in payload["engines"] if engine["engine"] == "tesseract"
        )
        self.assertFalse(tesseract["available"])
        self.assertEqual(tesseract["supported_languages"], [])
        self.assertEqual(
            tesseract["unavailable_reason"],
            "tessdata inspection failed exactly",
        )

    def test_worker_decoder_is_the_only_rgb_array_boundary(self):
        source = Image.new("L", (3, 2), color=127)
        encoded = io.BytesIO()
        source.save(encoded, format="PNG")

        decoded = main.OcrDispatcher._decode_image(None, encoded.getvalue())

        self.assertEqual(decoded.shape, (2, 3, 3))
        self.assertEqual(decoded.dtype, np.uint8)

    def test_tesseract_adapter_language_discovery_does_not_fake_empty_tessdata(self):
        from ocr import tesseract

        adapter = object.__new__(tesseract.TesseractOCR)
        with patch.object(
            tesseract.pytesseract,
            "get_languages",
            side_effect=RuntimeError("packaged tessdata unreadable"),
        ):
            with self.assertRaisesRegex(
                RuntimeError,
                "Failed to retrieve Tesseract language data: packaged tessdata unreadable",
            ):
                adapter._get_available_languages()

    def test_missing_tesseract_configuration_is_unavailable(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(main._configured_binary("tesseract"))
            available, reason = main._engine_availability(
                {
                    "engine": "tesseract",
                    "python_modules": [],
                    "binary": "tesseract",
                }
            )

        self.assertFalse(available)
        self.assertIn("missing executable: tesseract", reason)

    def test_explicit_tesseract_path_inspection_failure_never_falls_through(self):
        manifest = {
            "engine": "tesseract",
            "python_modules": [],
            "binary": "tesseract",
        }
        with (
            patch.dict(
                os.environ,
                {"NVC_TESSERACT_BIN": "/protected/tesseract"},
                clear=True,
            ),
            patch.object(Path, "stat", side_effect=PermissionError("binary denied")),
        ):
            available, reason = main._engine_availability(manifest)

        self.assertFalse(available)
        self.assertIn("Failed to inspect NVC_TESSERACT_BIN", reason)
        self.assertIn("binary denied", reason)

    def test_tesseract_factory_injects_the_backend_resolved_path(self):
        from ocr import tesseract

        adapter = object()
        with (
            patch.object(
                main,
                "_configured_binary",
                return_value="/configured/tesseract",
            ),
            patch.object(
                tesseract,
                "TesseractOCR",
                return_value=adapter,
            ) as constructor,
        ):
            self.assertIs(main._create_tesseract_engine("eng"), adapter)

        constructor.assert_called_once_with("/configured/tesseract")

    def test_tesseract_adapter_requires_an_injected_path(self):
        from ocr import tesseract

        for invalid_path in (None, "", Path("/configured/tesseract")):
            with self.subTest(path=invalid_path):
                with self.assertRaisesRegex(
                    ValueError,
                    "tesseract_path must be a non-empty string",
                ):
                    tesseract.TesseractOCR(invalid_path)

    def test_request_and_params_envelopes_are_exact(self):
        request = {
            "jsonrpc": "2.0",
            "method": "ping",
            "params": {"protocol_version": main.WORKER_PROTOCOL_VERSION, "payload": {}},
            "id": 1,
        }
        self.assertEqual(
            self.handler._validate_request_object(request),
            (1, "ping", request["params"]),
        )

        for invalid_request in (
            {key: value for key, value in request.items() if key != "params"},
            {**request, "legacy": True},
            {**request, "id": True},
            {**request, "id": -1},
            {**request, "id": 2**64},
        ):
            with self.subTest(request=invalid_request):
                with self.assertRaises(main.JsonRpcProtocolError):
                    self.handler._validate_request_object(invalid_request)

        envelope = request["params"]
        self.assertEqual(self.handler._decode_params_envelope(envelope), {})
        for invalid_envelope in (
            {"protocol_version": main.WORKER_PROTOCOL_VERSION},
            {**envelope, "legacy": True},
            {"protocol_version": main.WORKER_PROTOCOL_VERSION, "payload": None},
            {"protocol_version": main.WORKER_PROTOCOL_VERSION, "payload": []},
            {"protocol_version": True, "payload": {}},
            {"protocol_version": 1.0, "payload": {}},
            {"protocol_version": "1", "payload": {}},
        ):
            with self.subTest(envelope=invalid_envelope):
                with self.assertRaises(main.JsonRpcProtocolError):
                    self.handler._decode_params_envelope(invalid_envelope)

    def test_rejects_unknown_params_from_manifest_schema(self):
        with self.assertRaisesRegex(main.JsonRpcProtocolError, "unknown param"):
            self.handler._validate_method_params(
                "ocr.process",
                {
                    "operation_id": "op-1",
                    "image_path": "/tmp/frame.png",
                    "engine": "paddleocr",
                    "surprise": True,
                },
            )

        with self.assertRaisesRegex(main.JsonRpcProtocolError, "preprocessing_mode"):
            self.handler._validate_method_params(
                "ocr.process",
                {
                    "operation_id": "op-1",
                    "image_path": "/tmp/frame.png",
                    "engine": "paddleocr",
                    "preprocessing_mode": "subtitle",
                },
            )

    def test_rejects_pruned_optional_worker_methods(self):
        for method_name in (
            "ocr.process_batch",
            "ocr.ensemble",
            "model.unload",
            "frame.extract_sup",
            "frame.extract_vobsub",
        ):
            with self.subTest(method_name=method_name):
                with self.assertRaisesRegex(main.JsonRpcProtocolError, "Method not found"):
                    self.handler._validate_method_params(method_name, {})

    def test_normalizes_language_aliases_from_live_capabilities(self):
        with patch.object(main, "worker_capability_payload") as capabilities:
            capabilities.return_value = {
                "engines": [
                    {
                        "engine": "paddleocr",
                        "available": True,
                        "supported_languages": ["eng"],
                        "unavailable_reason": None,
                    }
                ]
            }
            params = self.handler._validate_method_params(
                "ocr.process",
                {
                    "operation_id": "op-1",
                    "image_path": "/tmp/frame.png",
                    "engine": "paddleocr",
                    "language": "en",
                },
            )

        self.assertEqual(params["language"], "eng")

    def test_worker_language_rejects_case_and_whitespace_normalization(self):
        for language in ("EN", " eng", "eng "):
            with self.subTest(language=language):
                with self.assertRaisesRegex(
                    main.JsonRpcProtocolError,
                    "whitespace-exact lowercase",
                ):
                    self.handler._validate_language("paddleocr", language)

    def test_ocr_language_is_required_instead_of_defaulting_to_english(self):
        with self.assertRaisesRegex(
            main.JsonRpcProtocolError, "missing required param.*language"
        ):
            self.handler._validate_method_params(
                "ocr.process",
                {
                    "operation_id": "op-1",
                    "image_path": "/tmp/frame.png",
                    "engine": "paddleocr",
                },
            )

    def test_ocr_frame_path_requires_one_exact_absolute_representation(self):
        for image_path in (
            "frame.png",
            "../frame.png",
            "/tmp/../frame.png",
            "/tmp/./frame.png",
            "/tmp//frame.png",
            "/tmp/frame.png/",
            "/",
            "/tmp/frame\0.png",
        ):
            with self.subTest(image_path=image_path):
                with self.assertRaisesRegex(
                    main.JsonRpcProtocolError,
                    "image_path must be an exact absolute file path",
                ):
                    self.handler._validate_method_params(
                        "ocr.process",
                        {
                            "operation_id": "op-1",
                            "image_path": image_path,
                            "engine": "paddleocr",
                            "language": "eng",
                        },
                    )

    def test_rejects_pruned_neural_language_aliases(self):
        with patch.object(main, "worker_capability_payload") as capabilities:
            capabilities.return_value = {
                "engines": [
                    {
                        "engine": "paddleocr",
                        "available": True,
                        "supported_languages": ["eng"],
                        "unavailable_reason": None,
                    }
                ]
            }
            with self.assertRaisesRegex(main.JsonRpcProtocolError, "not supported"):
                self.handler._validate_method_params(
                    "ocr.process",
                    {
                        "operation_id": "op-1",
                        "image_path": "/tmp/frame.png",
                        "engine": "paddleocr",
                        "language": "es",
                    },
                )

        with patch.object(main, "worker_capability_payload") as capabilities:
            capabilities.return_value = {
                "engines": [
                    {
                        "engine": "easyocr",
                        "available": True,
                        "supported_languages": ["eng"],
                        "unavailable_reason": None,
                    }
                ]
            }
            with self.assertRaisesRegex(main.JsonRpcProtocolError, "not supported"):
                self.handler._validate_method_params(
                    "ocr.process",
                    {
                        "operation_id": "op-2",
                        "image_path": "/tmp/frame.png",
                        "engine": "easyocr",
                        "language": "ja",
                    },
                )

    def test_rejects_unavailable_engine_before_inference(self):
        with patch.object(main, "worker_capability_payload") as capabilities:
            capabilities.return_value = {
                "engines": [
                    {
                        "engine": "paddleocr",
                        "available": False,
                        "supported_languages": [],
                        "unavailable_reason": "NVC_OCR_MODEL_DIR is not set",
                    }
                ]
            }
            with self.assertRaisesRegex(main.JsonRpcProtocolError, "not available"):
                self.handler._validate_method_params(
                    "ocr.process",
                    {
                        "operation_id": "op-1",
                        "image_path": "/tmp/frame.png",
                        "engine": "paddleocr",
                        "language": "eng",
                    },
                )

    def test_unavailable_engine_requires_capability_failure_reason(self):
        with patch.object(main, "worker_capability_payload") as capabilities:
            capabilities.return_value = {
                "engines": [
                    {
                        "engine": "paddleocr",
                        "available": False,
                        "supported_languages": [],
                        "unavailable_reason": None,
                    }
                ]
            }
            with self.assertRaisesRegex(
                main.JsonRpcProtocolError,
                "missing its failure reason",
            ) as error:
                self.handler._validate_language("paddleocr", "eng")

        self.assertEqual(error.exception.code, -32603)

    def test_rejects_language_for_unavailable_tesseract(self):
        with patch.object(main, "worker_capability_payload") as capabilities:
            capabilities.return_value = {
                "engines": [
                    {
                        "engine": "tesseract",
                        "available": False,
                        "supported_languages": [],
                        "unavailable_reason": "missing executable: tesseract",
                    }
                ]
            }
            with self.assertRaisesRegex(main.JsonRpcProtocolError, "not available"):
                self.handler._validate_method_params(
                    "ocr.process",
                    {
                        "operation_id": "op-1",
                        "image_path": "/tmp/frame.png",
                        "engine": "tesseract",
                        "language": "eng",
                    },
                )

    def test_worker_limits_are_ocr_image_limits(self):
        limits = main.worker_capability_payload()["limits"]

        self.assertEqual(limits["max_request_bytes"], main.MAX_REQUEST_BYTES)
        self.assertEqual(limits["max_response_bytes"], main.MAX_RESPONSE_BYTES)
        self.assertEqual(
            main.LineJsonRpcRequestHandler.max_line_bytes,
            main.MAX_REQUEST_BYTES,
        )
        self.assertEqual(limits["max_frame_bytes"], main.MAX_FRAME_IMAGE_BYTES)
        self.assertEqual(limits["max_frame_pixels"], main.MAX_FRAME_PIXELS)
        self.assertNotIn("max_extracted_frames", limits)

    def test_oversized_response_becomes_bounded_protocol_error(self):
        self.handler.wfile = io.BytesIO()
        with patch.object(main, "MAX_RESPONSE_BYTES", 256):
            self.handler._write_response(
                {
                    "jsonrpc": "2.0",
                    "result": {"text": "x" * 1_000},
                    "id": 7,
                }
            )

        payload = main.json.loads(self.handler.wfile.getvalue())
        self.assertEqual(payload["id"], 7)
        self.assertEqual(payload["error"]["code"], -32603)
        self.assertIn("size limit", payload["error"]["message"])

    def test_response_writer_rejects_invalid_internal_response_shape(self):
        self.handler.wfile = io.BytesIO()
        with self.assertRaisesRegex(RuntimeError, "missing=\\['id'\\]"):
            self.handler._write_response({"jsonrpc": "2.0", "result": {}})
        self.assertEqual(self.handler.wfile.getvalue(), b"")

        with self.assertRaisesRegex(RuntimeError, "exactly one of result or error"):
            self.handler._write_response(
                {
                    "jsonrpc": "2.0",
                    "result": {},
                    "error": {"code": -32603, "message": "invalid"},
                    "id": 7,
                }
            )
        self.assertEqual(self.handler.wfile.getvalue(), b"")

    def test_size_limit_error_must_itself_fit_the_protocol_limit(self):
        self.handler.wfile = io.BytesIO()
        with patch.object(main, "MAX_RESPONSE_BYTES", 32):
            with self.assertRaisesRegex(RuntimeError, "exceeds max_response_bytes"):
                self.handler._write_response(
                    {
                        "jsonrpc": "2.0",
                        "result": {"text": "x" * 1_000},
                        "id": 7,
                    }
                )
        self.assertEqual(self.handler.wfile.getvalue(), b"")

    def test_rejects_invalid_operation_id(self):
        with self.assertRaisesRegex(main.JsonRpcProtocolError, "operation_id"):
            self.handler._validate_method_params(
                "worker.cancel",
                {"operation_id": "x" * (main.MAX_OPERATION_ID_LENGTH + 1)},
            )


if __name__ == "__main__":
    unittest.main()
