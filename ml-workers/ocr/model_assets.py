"""
Local OCR model asset resolution.

The worker must not download neural OCR models implicitly. Optional model-backed
engines are available only when NVC_OCR_MODEL_DIR points at the checked manifest
layout in ocr_model_assets.v1.json.
"""

import json
import os
import hashlib
import stat
from pathlib import Path
from typing import Any, Dict, Iterable, Optional


MANIFEST_PATH = Path(__file__).resolve().parents[2] / "ocr_model_assets.v1.json"
MANIFEST_FIELDS = {"schema_version", "model_root_env", "offline_environment", "engines"}
ENGINE_FIELDS = {
    "asset_policy",
    "version",
    "license",
    "source_url",
    "memory_mb",
    "supported_languages",
    "runtime_language_codes",
    "assets",
    "notes",
}
ASSET_FIELDS = {
    "name",
    "relative_path",
    "source_url",
    "revision",
    "checksum_algorithm",
    "required_files",
    "checksum",
    "optional",
}


class ModelAssetError(RuntimeError):
    """Raised when a required OCR model asset is missing or misconfigured."""


def load_model_asset_manifest(path: Path) -> Dict[str, Any]:
    with path.open("r", encoding="utf-8") as manifest_file:
        manifest = json.load(manifest_file)

    validate_model_asset_manifest(manifest, path)

    return manifest


def model_root(manifest: Dict[str, Any]) -> Optional[Path]:
    env_name = manifest["model_root_env"]
    configured = os.environ.get(env_name)
    if configured is None:
        return None
    path = Path(configured)
    if not configured or not path.is_absolute():
        raise ModelAssetError(f"{env_name} must be an exact non-empty absolute path")
    return path


def configure_offline_environment(manifest: Dict[str, Any]) -> None:
    offline_environment = manifest.get("offline_environment")
    validate_offline_environment(offline_environment, "OCR model asset manifest")
    for key, value in offline_environment.items():
        os.environ[key] = value

    root = model_root(manifest)
    if root is None:
        return

    os.environ["HF_HOME"] = str(root / "huggingface")
    os.environ["HF_HUB_CACHE"] = str(root / "huggingface" / "hub")
    os.environ["EASYOCR_MODULE_PATH"] = str(root / "easyocr")
    os.environ["PADDLE_PDX_CACHE_HOME"] = str(root / "paddleocr")


def engine_manifest(engine: str, manifest: Dict[str, Any]) -> Dict[str, Any]:
    try:
        return manifest["engines"][engine]
    except KeyError as error:
        raise ModelAssetError(f"No model asset manifest entry for OCR engine: {engine}") from error


def engine_model_availability(
    engine: str,
    manifest: Dict[str, Any],
) -> tuple[bool, Optional[str]]:
    try:
        validate_model_asset_manifest(manifest)
    except ModelAssetError as error:
        return False, str(error)

    try:
        entry = engine_manifest(engine, manifest)
    except ModelAssetError as error:
        return False, str(error)

    policy = entry["asset_policy"]
    if policy == "system":
        return True, None

    if policy != "local_required":
        return False, f"unsupported model asset policy for {engine}: {policy}"

    root = model_root(manifest)
    env_name = manifest["model_root_env"]
    if root is None:
        return False, f"{env_name} is not set"
    try:
        root_kind = inspect_path_kind(root, f"{env_name} model root")
    except ModelAssetError as error:
        return False, str(error)
    if root_kind != "directory":
        return False, f"{env_name} is not a directory: {root}"

    missing = []
    invalid = []
    for asset in entry["assets"]:
        optional = asset.get("optional") is True
        try:
            asset_path = resolve_asset_path(root, asset["relative_path"])
        except ModelAssetError as error:
            invalid.append(str(error))
            continue
        try:
            asset_kind = inspect_path_kind(asset_path, "local model asset")
        except ModelAssetError as error:
            invalid.append(str(error))
            continue
        if asset_kind is None:
            if optional:
                continue
            missing.append(str(asset_path))
            continue
        if asset_kind not in {"file", "directory"}:
            invalid.append(f"local model asset is not a file or directory: {asset_path}")
            continue
        try:
            validate_required_asset_files(asset_path, asset)
        except ModelAssetError as error:
            invalid.append(str(error))
            continue
        checksum = asset["checksum"]
        if checksum is None:
            invalid.append(f"missing checksum for local model asset: {asset_path}")
            continue
        try:
            checksum_matches = asset_checksum_matches(asset_path, checksum)
        except (ModelAssetError, OSError) as error:
            invalid.append(f"failed to checksum local model asset {asset_path}: {error}")
            continue
        if not checksum_matches:
            invalid.append(f"checksum mismatch for {asset_path}")

    if missing:
        return False, f"missing local model asset(s): {', '.join(missing)}"
    if invalid:
        return False, "; ".join(invalid)

    return True, None


def engine_supported_languages(
    engine: str,
    manifest: Dict[str, Any],
) -> set[str]:
    entry = engine_manifest(engine, manifest)
    languages = entry.get("supported_languages")
    if not isinstance(languages, list) or not all(is_non_empty_string(item) for item in languages):
        raise ModelAssetError(f"{engine} must define supported_languages")
    return set(languages)


def engine_runtime_language(
    engine: str,
    language: str,
    manifest: Dict[str, Any],
) -> str:
    entry = engine_manifest(engine, manifest)
    supported_languages = engine_supported_languages(engine, manifest)
    if language not in supported_languages:
        supported = ", ".join(sorted(supported_languages))
        raise ModelAssetError(
            f"{engine} language '{language}' is not declared by the model asset manifest; "
            f"supported languages: {supported}"
        )

    runtime_language_codes = entry.get("runtime_language_codes")
    if runtime_language_codes is None:
        return language
    return runtime_language_codes[language]


def validate_all_model_assets(
    manifest: Dict[str, Any],
) -> Dict[str, tuple[bool, Optional[str]]]:
    validate_model_asset_manifest(manifest)

    return {
        engine: engine_model_availability(engine, manifest)
        for engine in sorted(manifest["engines"])
    }


def validate_model_asset_manifest(
    manifest: Dict[str, Any],
    manifest_path: Optional[Path] = None,
) -> None:
    location = str(manifest_path) if manifest_path else "OCR model asset manifest"
    if not isinstance(manifest, dict):
        raise ModelAssetError(f"{location} must be an object")
    reject_unknown_fields(manifest, MANIFEST_FIELDS, location)
    schema_version = manifest.get("schema_version")
    if type(schema_version) is not int or schema_version != 1:
        raise ModelAssetError(f"Unsupported OCR model asset manifest: {location}")
    require_non_empty_string(manifest, "model_root_env", location)
    validate_offline_environment(manifest.get("offline_environment"), location)

    engines = manifest.get("engines")
    if not isinstance(engines, dict) or not engines:
        raise ModelAssetError(f"{location} must define at least one engine")

    for engine_name, entry in engines.items():
        if not is_non_empty_string(engine_name):
            raise ModelAssetError(f"{location} engine names must be non-empty exact strings")
        context = f"{location} engine {engine_name}"
        if not isinstance(entry, dict):
            raise ModelAssetError(f"{context} must be an object")
        reject_unknown_fields(entry, ENGINE_FIELDS, context)
        require_non_empty_string(entry, "asset_policy", context)
        require_non_empty_string(entry, "version", context)
        require_non_empty_string(entry, "license", context)
        require_non_empty_string(entry, "source_url", context)
        memory_mb = entry.get("memory_mb")
        if type(memory_mb) is not int or memory_mb <= 0:
            raise ModelAssetError(f"{context} must define positive memory_mb")
        languages = entry.get("supported_languages")
        if not isinstance(languages, list) or not languages or not all(is_non_empty_string(item) for item in languages):
            raise ModelAssetError(f"{context} must define non-empty supported_languages")
        if len(set(languages)) != len(languages):
            raise ModelAssetError(f"{context} supported_languages must not contain duplicates")
        runtime_language_codes = entry.get("runtime_language_codes")
        if runtime_language_codes is not None:
            if not isinstance(runtime_language_codes, dict):
                raise ModelAssetError(f"{context} runtime_language_codes must be an object")
            if set(runtime_language_codes) != set(languages):
                raise ModelAssetError(
                    f"{context} runtime_language_codes must map every supported language exactly"
                )
            if not all(is_non_empty_string(value) for value in runtime_language_codes.values()):
                raise ModelAssetError(
                    f"{context} runtime_language_codes values must be non-empty strings"
                )
        if "notes" in entry and not is_non_empty_string(entry["notes"]):
            raise ModelAssetError(f"{context} notes must be a non-empty exact string")

        policy = entry.get("asset_policy")
        if policy == "system":
            if "assets" in entry:
                raise ModelAssetError(f"{context} with system policy must not define assets")
            continue
        if policy != "local_required":
            raise ModelAssetError(f"{context} has unsupported model asset policy: {policy}")

        assets = entry.get("assets")
        if not isinstance(assets, list) or not assets:
            raise ModelAssetError(f"{context} must define at least one local asset")
        for asset_index, asset in enumerate(assets):
            indexed_asset_context = f"{context} asset[{asset_index}]"
            if not isinstance(asset, dict):
                raise ModelAssetError(f"{indexed_asset_context} must be an object")
            reject_unknown_fields(asset, ASSET_FIELDS, indexed_asset_context)
            require_non_empty_string(asset, "name", indexed_asset_context)
            asset_context = f"{context} asset {asset['name']}"
            require_non_empty_string(asset, "relative_path", asset_context)
            validate_relative_path(asset["relative_path"], f"{asset_context} relative_path")
            require_non_empty_string(asset, "source_url", asset_context)
            require_non_empty_string(asset, "revision", asset_context)
            if "optional" in asset and type(asset["optional"]) is not bool:
                raise ModelAssetError(f"{asset_context} optional must be a boolean")
            if "checksum" not in asset:
                raise ModelAssetError(f"{asset_context} must declare checksum")
            if asset["checksum"] is not None and not isinstance(asset["checksum"], str):
                raise ModelAssetError(f"{asset_context} checksum must be a string or null")
            if asset["checksum"] is not None and not valid_sha256(asset["checksum"]):
                raise ModelAssetError(
                    f"{asset_context} checksum must be exactly 64 lowercase "
                    "hexadecimal SHA-256 characters"
                )
            if asset.get("checksum_algorithm") != "sha256":
                raise ModelAssetError(f"{asset_context} must use checksum_algorithm sha256")
            required_files = asset.get("required_files")
            if not isinstance(required_files, list) or not required_files:
                raise ModelAssetError(f"{asset_context} must define required_files")
            if not all(is_non_empty_string(item) for item in required_files):
                raise ModelAssetError(f"{asset_context} required_files must be non-empty strings")
            if len(set(required_files)) != len(required_files):
                raise ModelAssetError(f"{asset_context} required_files must not contain duplicates")
            for required_file in required_files:
                validate_relative_file_path(required_file, f"{asset_context} required file")


def validate_required_asset_files(asset_path: Path, asset: Dict[str, Any]) -> None:
    required_files = asset.get("required_files")
    if (
        not isinstance(required_files, list)
        or not required_files
        or not all(is_non_empty_string(item) for item in required_files)
    ):
        raise ModelAssetError(f"model asset {asset_path} must define required_files")
    asset_kind = inspect_path_kind(asset_path, "model asset")
    if asset_kind == "file":
        raise ModelAssetError(f"required_files are only supported for directory model assets: {asset_path}")
    if asset_kind != "directory":
        raise ModelAssetError(f"model asset is not a directory: {asset_path}")

    asset_root = asset_path.resolve()
    missing_files = []
    for required_file in required_files:
        validate_relative_file_path(required_file, f"required file for {asset_path}")
        candidate = (asset_root / required_file).resolve()
        try:
            candidate.relative_to(asset_root)
        except ValueError as error:
            raise ModelAssetError(
                f"required model file escapes {asset_root}: {required_file}"
            ) from error
        candidate_kind = inspect_path_kind(candidate, "required model file")
        if candidate_kind is None:
            missing_files.append(str(candidate))
        elif candidate_kind != "file":
            raise ModelAssetError(f"required model file is not a file: {candidate}")

    if missing_files:
        raise ModelAssetError(f"missing required model file(s): {', '.join(missing_files)}")


def require_non_empty_string(value: Dict[str, Any], field: str, context: str) -> None:
    if not is_non_empty_string(value.get(field)):
        raise ModelAssetError(f"{context} must define non-empty {field}")


def is_non_empty_string(value: Any) -> bool:
    return isinstance(value, str) and bool(value) and value.strip() == value


def validate_offline_environment(value: Any, context: str) -> None:
    if not isinstance(value, dict):
        raise ModelAssetError(f"{context} must define offline_environment as an object")
    if not all(is_non_empty_string(key) and is_non_empty_string(item) for key, item in value.items()):
        raise ModelAssetError(
            f"{context} offline_environment keys and values must be non-empty exact strings"
        )


def reject_unknown_fields(value: Dict[str, Any], allowed: set[str], context: str) -> None:
    unknown = sorted(set(value) - allowed)
    if unknown:
        raise ModelAssetError(f"{context} contains unknown field(s): {', '.join(unknown)}")


def validate_relative_file_path(value: str, context: str) -> None:
    path = Path(value)
    if path.is_absolute() or ".." in path.parts or value.endswith("/"):
        raise ModelAssetError(f"{context} must be a relative file path inside the model asset: {value}")


def validate_relative_path(value: str, context: str) -> None:
    path = Path(value)
    if path.is_absolute() or ".." in path.parts:
        raise ModelAssetError(f"{context} must be a relative path inside the model root: {value}")


def inspect_path_kind(path: Path, context: str) -> Optional[str]:
    try:
        mode = path.stat().st_mode
    except FileNotFoundError:
        return None
    except OSError as error:
        raise ModelAssetError(f"failed to inspect {context} {path}: {error}") from error

    if stat.S_ISREG(mode):
        return "file"
    if stat.S_ISDIR(mode):
        return "directory"
    return "other"


MODEL_ASSET_MANIFEST = load_model_asset_manifest(MANIFEST_PATH)


def require_engine_model_paths(
    engine: str,
    manifest: Dict[str, Any],
) -> Dict[str, Path]:
    available, reason = engine_model_availability(engine, manifest)
    if not available:
        if reason is None:
            raise ModelAssetError(
                f"OCR model availability invariant failed without a reason for {engine}"
            )
        raise ModelAssetError(reason)

    entry = engine_manifest(engine, manifest)
    if entry["asset_policy"] == "system":
        return {}

    root = model_root(manifest)
    if root is None:
        raise ModelAssetError(f"OCR model availability invariant lost its root for {engine}")

    paths = {}
    for asset in entry["assets"]:
        asset_path = resolve_asset_path(root, asset["relative_path"])
        asset_kind = inspect_path_kind(asset_path, "resolved model asset")
        if asset.get("optional") is True and asset_kind is None:
            continue
        if asset_kind not in {"file", "directory"}:
            raise ModelAssetError(
                f"resolved model asset is not a file or directory: {asset_path}"
            )
        paths[asset["name"]] = asset_path
    return paths


def resolve_asset_path(root: Path, relative_path: str) -> Path:
    root = root.resolve()
    asset_path = (root / relative_path).resolve()
    try:
        asset_path.relative_to(root)
    except ValueError as error:
        raise ModelAssetError(
            f"model asset path escapes {root}: {relative_path}"
        ) from error
    return asset_path


def asset_checksum_matches(asset_path: Path, expected_sha256: str) -> bool:
    return asset_sha256(asset_path) == expected_sha256


def asset_sha256(asset_path: Path) -> str:
    asset_kind = inspect_path_kind(asset_path, "checksummed model asset")
    if asset_kind == "file":
        return file_sha256(asset_path)
    if asset_kind == "directory":
        return directory_sha256(asset_path)
    raise ModelAssetError(f"checksummed model asset must be a file or directory: {asset_path}")


def file_sha256(asset_path: Path) -> str:
    digest = hashlib.sha256()
    with asset_path.open("rb") as asset_file:
        for chunk in iter(lambda: asset_file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def directory_sha256(asset_path: Path) -> str:
    digest = hashlib.sha256()
    files = list(iter_directory_files(asset_path))
    if not files:
        raise ModelAssetError(f"checksummed model asset directory is empty: {asset_path}")

    for file_path in files:
        relative_path = file_path.relative_to(asset_path).as_posix()
        digest.update(relative_path.encode("utf-8"))
        digest.update(b"\0")
        digest.update(bytes.fromhex(file_sha256(file_path)))
        digest.update(b"\0")

    return digest.hexdigest()


def iter_directory_files(asset_path: Path) -> Iterable[Path]:
    yield from iter_directory_files_under(asset_path)


def iter_directory_files_under(directory: Path) -> Iterable[Path]:
    try:
        with os.scandir(directory) as entries:
            ordered_entries = sorted(entries, key=lambda entry: entry.name)
    except OSError as error:
        raise ModelAssetError(
            f"failed to read checksummed model asset directory {directory}: {error}"
        ) from error

    for entry in ordered_entries:
        path = Path(entry.path)
        try:
            if entry.is_symlink():
                raise ModelAssetError(
                    f"checksummed model asset must not contain symlinks: {path}"
                )
            if entry.is_dir(follow_symlinks=False):
                yield from iter_directory_files_under(path)
            elif entry.is_file(follow_symlinks=False):
                yield path
            else:
                raise ModelAssetError(
                    f"checksummed model asset contains an unsupported filesystem node: {path}"
                )
        except OSError as error:
            raise ModelAssetError(
                f"failed to inspect checksummed model asset entry {path}: {error}"
            ) from error


def valid_sha256(value: str) -> bool:
    return len(value) == 64 and all(char in "0123456789abcdef" for char in value)
