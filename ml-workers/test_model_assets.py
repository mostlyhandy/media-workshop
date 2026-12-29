import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
from ocr import model_assets


def manifest_with_engines(engines):
    return {
        "schema_version": 1,
        "model_root_env": "NVC_TEST_MODEL_DIR",
        "offline_environment": {},
        "engines": engines,
    }


def system_engine():
    return {
        "asset_policy": "system",
        "version": "installed",
        "license": "Apache-2.0",
        "source_url": "https://example.test/tesseract",
        "memory_mb": 100,
        "supported_languages": ["eng"],
    }


def local_engine(assets):
    return {
        "asset_policy": "local_required",
        "version": "test-model",
        "license": "Apache-2.0",
        "source_url": "https://example.test/model",
        "memory_mb": 256,
        "supported_languages": ["eng"],
        "assets": assets,
    }


def local_asset(name, relative_path, required_files=None, checksum=None, optional=False):
    asset = {
        "name": name,
        "relative_path": relative_path,
        "source_url": "https://example.test/model",
        "revision": "test-revision",
        "checksum_algorithm": "sha256",
        "required_files": ["model.bin"] if required_files is None else required_files,
        "checksum": checksum,
    }
    if optional:
        asset["optional"] = True
    return asset


class TestModelAssets(unittest.TestCase):
    def test_model_asset_helpers_require_the_exact_manifest(self):
        with self.assertRaises(TypeError):
            model_assets.load_model_asset_manifest()
        with self.assertRaises(TypeError):
            model_assets.engine_model_availability("tesseract")
        with self.assertRaises(TypeError):
            model_assets.require_engine_model_paths("trocr")

    def test_explicit_empty_manifest_is_rejected_instead_of_using_global_default(self):
        available, reason = model_assets.engine_model_availability("tesseract", {})

        self.assertFalse(available)
        self.assertIn("Unsupported OCR model asset manifest", reason)

    def test_model_root_distinguishes_absence_from_invalid_explicit_paths(self):
        manifest = manifest_with_engines({"tesseract": system_engine()})

        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(model_assets.model_root(manifest))

        for configured in ("", "relative/models", "~/models"):
            with self.subTest(configured=configured):
                with patch.dict(
                    os.environ,
                    {"NVC_TEST_MODEL_DIR": configured},
                    clear=True,
                ):
                    with self.assertRaisesRegex(
                        model_assets.ModelAssetError,
                        "must be an exact non-empty absolute path",
                    ):
                        model_assets.model_root(manifest)

        with patch.dict(
            os.environ,
            {"NVC_TEST_MODEL_DIR": "/absolute/models"},
            clear=True,
        ):
            self.assertEqual(
                model_assets.model_root(manifest),
                Path("/absolute/models"),
            )

    def test_schema_version_requires_exact_integer_one(self):
        for schema_version in ("1", True, 1.0, None):
            with self.subTest(schema_version=schema_version):
                manifest = manifest_with_engines({"tesseract": system_engine()})
                manifest["schema_version"] = schema_version

                with self.assertRaisesRegex(
                    model_assets.ModelAssetError,
                    "Unsupported OCR model asset manifest",
                ):
                    model_assets.validate_model_asset_manifest(manifest)

    def test_manifest_requires_exact_offline_environment(self):
        manifest = manifest_with_engines({"tesseract": system_engine()})
        del manifest["offline_environment"]
        with self.assertRaisesRegex(model_assets.ModelAssetError, "offline_environment"):
            model_assets.validate_model_asset_manifest(manifest)

        manifest["offline_environment"] = {"HF_HUB_OFFLINE": 1}
        with self.assertRaisesRegex(model_assets.ModelAssetError, "exact strings"):
            model_assets.validate_model_asset_manifest(manifest)

    def test_local_asset_optional_flag_requires_a_boolean(self):
        asset = local_asset("model", "trocr/base-printed")
        asset["optional"] = "true"
        manifest = manifest_with_engines({"trocr": local_engine([asset])})

        available, reason = model_assets.engine_model_availability("trocr", manifest)

        self.assertFalse(available)
        self.assertIn("optional must be a boolean", reason)

    def test_manifest_rejects_unknown_fields_and_system_asset_catalogs(self):
        for scope in ("manifest", "engine", "asset"):
            with self.subTest(scope=scope):
                manifest = manifest_with_engines({
                    "trocr": local_engine([
                        local_asset("model", "trocr/base-printed")
                    ])
                })
                if scope == "manifest":
                    manifest["legacy"] = True
                elif scope == "engine":
                    manifest["engines"]["trocr"]["legacy"] = True
                else:
                    manifest["engines"]["trocr"]["assets"][0]["legacy"] = True

                with self.assertRaisesRegex(model_assets.ModelAssetError, "unknown field"):
                    model_assets.validate_model_asset_manifest(manifest)

        system = system_engine()
        system["assets"] = [local_asset("unused", "unused")]
        manifest = manifest_with_engines({"tesseract": system})
        with self.assertRaisesRegex(model_assets.ModelAssetError, "must not define assets"):
            model_assets.validate_model_asset_manifest(manifest)

    def test_required_file_validation_does_not_treat_missing_contract_as_empty(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            with self.assertRaisesRegex(model_assets.ModelAssetError, "required_files"):
                model_assets.validate_required_asset_files(Path(temp_dir), {})

    def test_path_inspection_distinguishes_absence_from_operating_system_errors(self):
        path = Path("/protected/model")
        with patch.object(Path, "stat", side_effect=FileNotFoundError()):
            self.assertIsNone(model_assets.inspect_path_kind(path, "model asset"))

        with patch.object(Path, "stat", side_effect=PermissionError("model denied")):
            with self.assertRaisesRegex(
                model_assets.ModelAssetError,
                "failed to inspect model asset.*model denied",
            ):
                model_assets.inspect_path_kind(path, "model asset")

    def test_optional_model_asset_inspection_failure_is_not_treated_as_absence(self):
        manifest = manifest_with_engines({
            "trocr": local_engine([
                local_asset(
                    "optional_model",
                    "trocr/optional",
                    optional=True,
                )
            ])
        })
        with (
            patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": "/models"}, clear=True),
            patch.object(
                model_assets,
                "inspect_path_kind",
                side_effect=[
                    "directory",
                    model_assets.ModelAssetError("optional asset inspection denied"),
                ],
            ),
        ):
            available, reason = model_assets.engine_model_availability("trocr", manifest)

        self.assertFalse(available)
        self.assertIn("optional asset inspection denied", reason)

    def test_checksummed_directory_traversal_errors_and_symlinks_are_explicit(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            model_dir = Path(temp_dir, "model")
            model_dir.mkdir()
            Path(model_dir, "config.json").write_bytes(b"config")

            with patch.object(
                model_assets.os,
                "scandir",
                side_effect=PermissionError("directory denied"),
            ):
                with self.assertRaisesRegex(
                    model_assets.ModelAssetError,
                    "failed to read checksummed model asset directory.*directory denied",
                ):
                    model_assets.directory_sha256(model_dir)

            outside = Path(temp_dir, "outside.bin")
            outside.write_bytes(b"outside")
            Path(model_dir, "linked.bin").symlink_to(outside)
            with self.assertRaisesRegex(
                model_assets.ModelAssetError,
                "must not contain symlinks",
            ):
                model_assets.directory_sha256(model_dir)

    def test_system_engine_does_not_require_model_root(self):
        manifest = manifest_with_engines({"tesseract": system_engine()})

        available, reason = model_assets.engine_model_availability("tesseract", manifest)

        self.assertTrue(available)
        self.assertIsNone(reason)

    def test_validate_all_model_assets_reports_every_declared_engine(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            model_dir = Path(temp_dir, "trocr", "base-printed")
            model_dir.mkdir(parents=True)
            Path(model_dir, "config.json").write_bytes(b"trocr-config")
            manifest = manifest_with_engines({
                "tesseract": system_engine(),
                "trocr": local_engine([
                    local_asset(
                        "model",
                        "trocr/base-printed",
                        required_files=["config.json"],
                        checksum=model_assets.directory_sha256(model_dir),
                    )
                ]),
            })

            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                availability = model_assets.validate_all_model_assets(manifest)

        self.assertEqual(set(availability), {"tesseract", "trocr"})
        self.assertEqual(availability["tesseract"], (True, None))
        self.assertEqual(availability["trocr"], (True, None))

    def test_engine_supported_languages_are_manifest_declared(self):
        manifest = manifest_with_engines({
            "easyocr": local_engine([
                local_asset("model_storage", "easyocr/models")
            ])
        })
        manifest["engines"]["easyocr"]["supported_languages"] = ["eng", "jpn"]

        self.assertEqual(
            model_assets.engine_supported_languages("easyocr", manifest),
            {"eng", "jpn"},
        )

    def test_runtime_language_codes_are_manifest_owned(self):
        manifest = manifest_with_engines({
            "tesseract": system_engine(),
            "easyocr": local_engine([
                local_asset("model_storage", "easyocr/models")
            ]),
        })
        manifest["engines"]["easyocr"]["runtime_language_codes"] = {"eng": "en"}

        self.assertEqual(
            model_assets.engine_runtime_language("tesseract", "eng", manifest),
            "eng",
        )
        self.assertEqual(
            model_assets.engine_runtime_language("easyocr", "eng", manifest),
            "en",
        )
        with self.assertRaisesRegex(model_assets.ModelAssetError, "not declared"):
            model_assets.engine_runtime_language("easyocr", "spa", manifest)

    def test_runtime_language_codes_must_exactly_cover_supported_languages(self):
        manifest = manifest_with_engines({
            "easyocr": local_engine([
                local_asset("model_storage", "easyocr/models")
            ])
        })
        manifest["engines"]["easyocr"]["supported_languages"] = ["eng", "jpn"]
        manifest["engines"]["easyocr"]["runtime_language_codes"] = {"eng": "en"}

        with self.assertRaisesRegex(
            model_assets.ModelAssetError,
            "must map every supported language exactly",
        ):
            model_assets.validate_model_asset_manifest(manifest)

    def test_validate_all_model_assets_reports_mixed_availability(self):
        manifest = manifest_with_engines({
            "tesseract": system_engine(),
            "trocr": local_engine([
                local_asset("model", "trocr/base-printed", required_files=["config.json"])
            ]),
        })

        with patch.dict(os.environ, {}, clear=True):
            availability = model_assets.validate_all_model_assets(manifest)

        self.assertEqual(availability["tesseract"], (True, None))
        self.assertFalse(availability["trocr"][0])
        self.assertIn("NVC_TEST_MODEL_DIR is not set", availability["trocr"][1])

    def test_local_engine_requires_configured_root_and_assets(self):
        manifest = manifest_with_engines({
            "paddleocr": local_engine([
                local_asset("detector", "paddleocr/det"),
                local_asset("recognizer", "paddleocr/rec"),
            ])
        })

        with patch.dict(os.environ, {}, clear=True):
            available, reason = model_assets.engine_model_availability("paddleocr", manifest)
        self.assertFalse(available)
        self.assertIn("NVC_TEST_MODEL_DIR is not set", reason)

        with tempfile.TemporaryDirectory() as temp_dir:
            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                available, reason = model_assets.engine_model_availability("paddleocr", manifest)
            self.assertFalse(available)
            self.assertIn("missing local model asset", reason)

            det_dir = Path(temp_dir, "paddleocr", "det")
            rec_dir = Path(temp_dir, "paddleocr", "rec")
            det_dir.mkdir(parents=True)
            rec_dir.mkdir(parents=True)
            Path(det_dir, "model.bin").write_bytes(b"detector")
            Path(rec_dir, "model.bin").write_bytes(b"recognizer")

            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                available, reason = model_assets.engine_model_availability("paddleocr", manifest)
            self.assertFalse(available)
            self.assertIn("missing checksum", reason)

            manifest["engines"]["paddleocr"]["assets"][0]["checksum"] = model_assets.directory_sha256(det_dir)
            manifest["engines"]["paddleocr"]["assets"][1]["checksum"] = model_assets.directory_sha256(rec_dir)

            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                available, reason = model_assets.engine_model_availability("paddleocr", manifest)
            self.assertTrue(available)
            self.assertIsNone(reason)

    def test_require_engine_model_paths_returns_resolved_assets(self):
        manifest = manifest_with_engines({
            "trocr": local_engine([
                local_asset("model", "trocr/base-printed", required_files=["config.json"])
            ])
        })

        with tempfile.TemporaryDirectory() as temp_dir:
            model_dir = Path(temp_dir, "trocr", "base-printed")
            model_dir.mkdir(parents=True)
            Path(model_dir, "config.json").write_bytes(b"trocr-config")
            manifest["engines"]["trocr"]["assets"][0]["checksum"] = model_assets.directory_sha256(model_dir)

            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                paths = model_assets.require_engine_model_paths("trocr", manifest)

        self.assertEqual(paths["model"], model_dir.resolve())

    def test_rejects_model_asset_paths_that_escape_root(self):
        manifest = manifest_with_engines({
            "trocr": local_engine([
                local_asset("model", "../outside", required_files=["config.json"])
            ])
        })

        with tempfile.TemporaryDirectory() as temp_dir:
            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                available, reason = model_assets.engine_model_availability("trocr", manifest)

        self.assertFalse(available)
        self.assertIn("relative path", reason)

    def test_validates_checksummed_model_assets(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            model_dir = Path(temp_dir, "trocr", "base-printed")
            model_dir.mkdir(parents=True)
            Path(model_dir, "config.json").write_bytes(b"model-config")
            digest = model_assets.directory_sha256(model_dir)

            manifest = manifest_with_engines({
                "trocr": local_engine([
                    local_asset(
                        "model",
                        "trocr/base-printed",
                        required_files=["config.json"],
                        checksum=digest,
                    )
                ])
            })

            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                available, reason = model_assets.engine_model_availability("trocr", manifest)
            self.assertTrue(available)
            self.assertIsNone(reason)

            manifest["engines"]["trocr"]["assets"][0]["checksum"] = "0" * 64
            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                available, reason = model_assets.engine_model_availability("trocr", manifest)
            self.assertFalse(available)
            self.assertIn("checksum mismatch", reason)

    def test_validates_checksummed_directory_assets(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            model_dir = Path(temp_dir, "easyocr", "models")
            model_dir.mkdir(parents=True)
            Path(model_dir, "craft.pt").write_bytes(b"detector")
            Path(model_dir, "english_g2.pth").write_bytes(b"recognizer")
            digest = model_assets.directory_sha256(model_dir)

            manifest = manifest_with_engines({
                "easyocr": local_engine([
                    local_asset(
                        "model_storage",
                        "easyocr/models",
                        required_files=["craft.pt", "english_g2.pth"],
                        checksum=digest,
                    )
                ])
            })

            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                available, reason = model_assets.engine_model_availability("easyocr", manifest)
            self.assertTrue(available)
            self.assertIsNone(reason)

            Path(model_dir, "english_g2.pth").write_bytes(b"changed")
            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                available, reason = model_assets.engine_model_availability("easyocr", manifest)
            self.assertFalse(available)
            self.assertIn("checksum mismatch", reason)

    def test_rejects_noncanonical_local_asset_checksums(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            model_file = Path(temp_dir, "trocr", "base-printed", "config.json")
            model_file.parent.mkdir(parents=True)
            model_file.write_bytes(b"model-config")
            for checksum in ("not-a-sha256", "A" * 64):
                with self.subTest(checksum=checksum):
                    manifest = manifest_with_engines({
                        "trocr": local_engine([
                            local_asset(
                                "model",
                                "trocr/base-printed",
                                required_files=["config.json"],
                                checksum=checksum,
                            )
                        ])
                    })

                    with patch.dict(
                        os.environ,
                        {"NVC_TEST_MODEL_DIR": temp_dir},
                        clear=True,
                    ):
                        available, reason = model_assets.engine_model_availability(
                            "trocr", manifest
                        )
                    self.assertFalse(available)
                    self.assertIn("64 lowercase hexadecimal SHA-256", reason)

    def test_model_asset_checksum_comparison_is_case_exact(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            model_file = Path(temp_dir, "model.bin")
            model_file.write_bytes(b"model-config")
            checksum = model_assets.file_sha256(model_file)
            uppercase_checksum = checksum.upper()

            self.assertNotEqual(checksum, uppercase_checksum)
            self.assertTrue(model_assets.asset_checksum_matches(model_file, checksum))
            self.assertFalse(
                model_assets.asset_checksum_matches(model_file, uppercase_checksum)
            )

    def test_rejects_manifest_without_release_metadata(self):
        manifest = manifest_with_engines({
            "trocr": {
                "asset_policy": "local_required",
                "version": "test-model",
                "license": "Apache-2.0",
                "memory_mb": 256,
                "supported_languages": ["eng"],
                "assets": [local_asset("model", "trocr/base-printed")],
            }
        })

        available, reason = model_assets.engine_model_availability("trocr", manifest)

        self.assertFalse(available)
        self.assertIn("source_url", reason)

    def test_rejects_local_asset_without_required_files_contract(self):
        asset = local_asset("model", "trocr/base-printed")
        del asset["required_files"]
        manifest = manifest_with_engines({"trocr": local_engine([asset])})

        available, reason = model_assets.engine_model_availability("trocr", manifest)

        self.assertFalse(available)
        self.assertIn("required_files", reason)

    def test_rejects_existing_asset_missing_required_model_files(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            model_dir = Path(temp_dir, "trocr", "base-printed")
            model_dir.mkdir(parents=True)
            Path(model_dir, "config.json").write_bytes(b"model-config")
            manifest = manifest_with_engines({
                "trocr": local_engine([
                    local_asset(
                        "model",
                        "trocr/base-printed",
                        required_files=["config.json", "tokenizer_config.json"],
                        checksum=model_assets.directory_sha256(model_dir),
                    )
                ])
            })

            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                available, reason = model_assets.engine_model_availability("trocr", manifest)

        self.assertFalse(available)
        self.assertIn("missing required model file", reason)

    def test_configure_offline_environment_sets_defaults(self):
        manifest = {
            "schema_version": 1,
            "model_root_env": "NVC_TEST_MODEL_DIR",
            "offline_environment": {
                "HF_HUB_OFFLINE": "1",
                "TRANSFORMERS_OFFLINE": "1",
            },
            "engines": {},
        }

        with patch.dict(os.environ, {}, clear=True):
            model_assets.configure_offline_environment(manifest)
            self.assertEqual(os.environ["HF_HUB_OFFLINE"], "1")
            self.assertEqual(os.environ["TRANSFORMERS_OFFLINE"], "1")

    def test_configure_offline_environment_overrides_download_enabling_env(self):
        manifest = {
            "schema_version": 1,
            "model_root_env": "NVC_TEST_MODEL_DIR",
            "offline_environment": {
                "HF_HUB_OFFLINE": "1",
                "TRANSFORMERS_OFFLINE": "1",
            },
            "engines": {},
        }

        with tempfile.TemporaryDirectory() as temp_dir:
            with patch.dict(
                os.environ,
                {
                    "NVC_TEST_MODEL_DIR": temp_dir,
                    "HF_HUB_OFFLINE": "0",
                    "TRANSFORMERS_OFFLINE": "0",
                    "HF_HOME": "/tmp/ambient-hf",
                    "EASYOCR_MODULE_PATH": "/tmp/ambient-easyocr",
                    "PADDLE_PDX_CACHE_HOME": "/tmp/ambient-paddleocr",
                },
                clear=True,
            ):
                model_assets.configure_offline_environment(manifest)
                root = Path(temp_dir)
                self.assertEqual(os.environ["HF_HUB_OFFLINE"], "1")
                self.assertEqual(os.environ["TRANSFORMERS_OFFLINE"], "1")
                self.assertEqual(os.environ["HF_HOME"], str(root / "huggingface"))
                self.assertEqual(os.environ["EASYOCR_MODULE_PATH"], str(root / "easyocr"))
                self.assertEqual(os.environ["PADDLE_PDX_CACHE_HOME"], str(root / "paddleocr"))

    def test_configure_offline_environment_scopes_model_caches_to_root(self):
        manifest = {
            "schema_version": 1,
            "model_root_env": "NVC_TEST_MODEL_DIR",
            "offline_environment": {},
            "engines": {},
        }

        with tempfile.TemporaryDirectory() as temp_dir:
            with patch.dict(os.environ, {"NVC_TEST_MODEL_DIR": temp_dir}, clear=True):
                model_assets.configure_offline_environment(manifest)
                root = Path(temp_dir)
                self.assertEqual(os.environ["HF_HOME"], str(root / "huggingface"))
                self.assertEqual(os.environ["HF_HUB_CACHE"], str(root / "huggingface" / "hub"))
                self.assertEqual(os.environ["EASYOCR_MODULE_PATH"], str(root / "easyocr"))
                self.assertEqual(os.environ["PADDLE_PDX_CACHE_HOME"], str(root / "paddleocr"))


if __name__ == "__main__":
    unittest.main()
