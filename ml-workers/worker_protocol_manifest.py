"""Exact loader and validator for the shared ML worker protocol manifest."""

import json
import math
from pathlib import Path
from typing import Any, Dict, Optional

from ocr.model_assets import validate_model_asset_manifest


MANIFEST_PATH = Path(__file__).resolve().parent.parent / "worker_protocol.v1.json"
PROTOCOL_VERSION = 1
MANIFEST_FIELDS = {"protocol_version", "limits", "ocr_policy", "methods", "engines"}
LIMIT_FIELDS = {
    "max_request_bytes",
    "max_response_bytes",
    "max_frame_bytes",
    "max_frame_pixels",
    "max_operation_id_length",
}
OCR_POLICY_FIELDS = {
    "confidence_threshold",
    "default_primary_order",
    "escalation_order_by_primary",
}
METHOD_FIELDS = {"name", "allowed_params", "required_params", "operation"}
ENGINE_FIELDS = {
    "engine",
    "label",
    "description",
    "language_aliases",
    "gpu_accelerated",
    "default_engine",
    "recommended_use",
    "python_modules",
    "binary",
}


class WorkerProtocolManifestError(RuntimeError):
    """Raised when the worker protocol manifest is malformed or inconsistent."""


def load_worker_protocol_manifest(
    path: Path,
    model_asset_manifest: Dict[str, Any],
) -> Dict[str, Any]:
    with path.open("r", encoding="utf-8") as manifest_file:
        manifest = json.load(manifest_file)

    validate_worker_protocol_manifest(manifest, model_asset_manifest, path)
    return manifest


def validate_worker_protocol_manifest(
    manifest: Dict[str, Any],
    model_asset_manifest: Dict[str, Any],
    manifest_path: Optional[Path] = None,
) -> None:
    location = str(manifest_path) if manifest_path is not None else "worker protocol manifest"
    require_object(manifest, location)
    reject_unknown_fields(manifest, MANIFEST_FIELDS, location)

    protocol_version = require_field(manifest, "protocol_version", location)
    if type(protocol_version) is not int or protocol_version != PROTOCOL_VERSION:
        raise WorkerProtocolManifestError(
            f"{location} protocol_version must be exact integer {PROTOCOL_VERSION}"
        )

    limits = require_object_field(manifest, "limits", location)
    reject_unknown_fields(limits, LIMIT_FIELDS, f"{location} limits")
    if set(limits) != LIMIT_FIELDS:
        raise_missing_fields(limits, LIMIT_FIELDS, f"{location} limits")
    for field in sorted(LIMIT_FIELDS):
        value = limits[field]
        if type(value) is not int or value <= 0:
            raise WorkerProtocolManifestError(
                f"{location} limits.{field} must be a positive integer"
            )

    validate_model_asset_manifest(model_asset_manifest)

    engines = require_list_field(manifest, "engines", location, nonempty=True)
    engine_names = validate_engines(
        engines,
        model_asset_manifest["engines"],
        location,
    )
    validate_ocr_policy(
        require_object_field(manifest, "ocr_policy", location),
        engine_names,
        location,
    )
    validate_methods(require_list_field(manifest, "methods", location, nonempty=True), location)


def validate_methods(methods: list[Any], location: str) -> None:
    method_names = set()
    for index, method in enumerate(methods):
        context = f"{location} methods[{index}]"
        require_object(method, context)
        reject_unknown_fields(method, METHOD_FIELDS, context)
        raise_missing_fields(method, METHOD_FIELDS, context)

        name = require_exact_string(method["name"], f"{context}.name")
        if name in method_names:
            raise WorkerProtocolManifestError(f"{location} contains duplicate method {name}")
        method_names.add(name)

        allowed = require_exact_string_list(
            method["allowed_params"], f"{context}.allowed_params"
        )
        required = require_exact_string_list(
            method["required_params"], f"{context}.required_params"
        )
        undeclared = set(required) - set(allowed)
        if undeclared:
            raise WorkerProtocolManifestError(
                f"{context} requires undeclared parameter(s): {', '.join(sorted(undeclared))}"
            )

        operation = method["operation"]
        if type(operation) is not bool:
            raise WorkerProtocolManifestError(f"{context}.operation must be a boolean")
        if operation and "operation_id" not in required:
            raise WorkerProtocolManifestError(
                f"{context} operation methods must require operation_id"
            )


def validate_engines(
    engines: list[Any], model_engine_entries: Dict[str, Any], location: str
) -> set[str]:
    model_engines = set(model_engine_entries)
    engine_names = set()
    default_engine_count = 0
    supported_languages_by_engine = {
        engine: set(entry["supported_languages"])
        for engine, entry in model_engine_entries.items()
    }

    for index, engine in enumerate(engines):
        context = f"{location} engines[{index}]"
        require_object(engine, context)
        reject_unknown_fields(engine, ENGINE_FIELDS, context)
        raise_missing_fields(engine, ENGINE_FIELDS, context)

        engine_name = require_exact_string(engine["engine"], f"{context}.engine")
        if engine_name in engine_names:
            raise WorkerProtocolManifestError(
                f"{location} contains duplicate OCR engine {engine_name}"
            )
        if engine_name not in supported_languages_by_engine:
            raise WorkerProtocolManifestError(
                f"{context}.engine {engine_name} is not present in the model asset manifest"
            )
        engine_names.add(engine_name)

        for field in ("label", "description", "recommended_use"):
            require_exact_string(engine[field], f"{context}.{field}")

        aliases = engine["language_aliases"]
        require_object(aliases, f"{context}.language_aliases")
        supported_languages = supported_languages_by_engine[engine_name]
        for alias, canonical in aliases.items():
            require_exact_string(alias, f"{context}.language_aliases key")
            require_exact_string(canonical, f"{context}.language_aliases.{alias}")
            if canonical not in supported_languages:
                raise WorkerProtocolManifestError(
                    f"{context}.language_aliases.{alias} must target a model-manifest language"
                )

        for field in ("gpu_accelerated", "default_engine"):
            if type(engine[field]) is not bool:
                raise WorkerProtocolManifestError(f"{context}.{field} must be a boolean")
        if engine["default_engine"]:
            default_engine_count += 1

        require_exact_string_list(engine["python_modules"], f"{context}.python_modules")
        binary = engine["binary"]
        if binary is not None:
            require_exact_string(binary, f"{context}.binary")

    if engine_names != model_engines:
        raise WorkerProtocolManifestError(
            f"{location} engines {sorted(engine_names)} do not match model asset engines "
            f"{sorted(model_engines)}"
        )
    if default_engine_count != 1:
        raise WorkerProtocolManifestError(
            f"{location} must declare exactly one default OCR engine"
        )
    return engine_names


def validate_ocr_policy(policy: Dict[str, Any], engines: set[str], location: str) -> None:
    context = f"{location} ocr_policy"
    reject_unknown_fields(policy, OCR_POLICY_FIELDS, context)
    raise_missing_fields(policy, OCR_POLICY_FIELDS, context)

    threshold = policy["confidence_threshold"]
    if (
        type(threshold) not in (int, float)
        or not math.isfinite(threshold)
        or not 0.0 <= threshold <= 1.0
    ):
        raise WorkerProtocolManifestError(
            f"{context}.confidence_threshold must be a finite number between 0.0 and 1.0"
        )

    validate_engine_order(
        policy["default_primary_order"],
        engines,
        f"{context}.default_primary_order",
        nonempty=True,
    )

    escalation = policy["escalation_order_by_primary"]
    require_object(escalation, f"{context}.escalation_order_by_primary")
    if set(escalation) != engines:
        raise WorkerProtocolManifestError(
            f"{context}.escalation_order_by_primary must map every OCR engine exactly"
        )
    for primary, order in escalation.items():
        require_exact_string(primary, f"{context}.escalation_order_by_primary key")
        validated_order = validate_engine_order(
            order,
            engines,
            f"{context}.escalation_order_by_primary.{primary}",
            nonempty=False,
        )
        if primary in validated_order:
            raise WorkerProtocolManifestError(
                f"{context}.escalation_order_by_primary.{primary} must not include its primary engine"
            )


def validate_engine_order(
    value: Any,
    engines: set[str],
    context: str,
    *,
    nonempty: bool,
) -> list[str]:
    order = require_exact_string_list(value, context, nonempty=nonempty)
    unknown = set(order) - engines
    if unknown:
        raise WorkerProtocolManifestError(
            f"{context} references unknown OCR engine(s): {', '.join(sorted(unknown))}"
        )
    return order


def require_field(value: Dict[str, Any], field: str, context: str) -> Any:
    if field not in value:
        raise WorkerProtocolManifestError(f"{context} is missing field: {field}")
    return value[field]


def require_object_field(value: Dict[str, Any], field: str, context: str) -> Dict[str, Any]:
    field_value = require_field(value, field, context)
    require_object(field_value, f"{context}.{field}")
    return field_value


def require_list_field(
    value: Dict[str, Any], field: str, context: str, *, nonempty: bool
) -> list[Any]:
    field_value = require_field(value, field, context)
    if type(field_value) is not list or (nonempty and not field_value):
        suffix = " a non-empty array" if nonempty else " an array"
        raise WorkerProtocolManifestError(f"{context}.{field} must be{suffix}")
    return field_value


def require_object(value: Any, context: str) -> None:
    if type(value) is not dict:
        raise WorkerProtocolManifestError(f"{context} must be an object")


def require_exact_string(value: Any, context: str) -> str:
    if type(value) is not str or not value or value.strip() != value:
        raise WorkerProtocolManifestError(
            f"{context} must be a nonblank whitespace-exact string"
        )
    return value


def require_exact_string_list(
    value: Any, context: str, *, nonempty: bool = False
) -> list[str]:
    if type(value) is not list or (nonempty and not value):
        suffix = "non-empty " if nonempty else ""
        raise WorkerProtocolManifestError(f"{context} must be a {suffix}string array")
    for item in value:
        require_exact_string(item, context)
    if len(set(value)) != len(value):
        raise WorkerProtocolManifestError(f"{context} must not contain duplicates")
    return value


def reject_unknown_fields(value: Dict[str, Any], allowed: set[str], context: str) -> None:
    unknown = sorted(set(value) - allowed)
    if unknown:
        raise WorkerProtocolManifestError(
            f"{context} contains unknown field(s): {', '.join(unknown)}"
        )


def raise_missing_fields(value: Dict[str, Any], required: set[str], context: str) -> None:
    missing = sorted(required - set(value))
    if missing:
        raise WorkerProtocolManifestError(
            f"{context} is missing field(s): {', '.join(missing)}"
        )
