"""
NVC Subtitle Toolkit - ML Worker Process

This is the main entry point for Python ML workers that handle:
- OCR inference (Tesseract, PaddleOCR, EasyOCR, TrOCR)

Workers communicate with the Electron main process via JSON-RPC over Unix domain sockets.

Architecture:
- Electron owns the worker lifecycle
- Each worker has a unique ID and Unix socket
- Workers lazy-load ML models on first use
- Graceful shutdown on SIGTERM/SIGINT
"""

import sys
import os
import argparse
import logging
import signal
import stat
import json
import socket
import socketserver
import time
import importlib.util
import math
import subprocess
import threading
from io import BytesIO
from numbers import Real
from pathlib import Path
from typing import Callable, Optional, Dict, Any, List

# Image processing
import numpy as np
from PIL import Image

from ocr.model_assets import (
    MODEL_ASSET_MANIFEST,
    configure_offline_environment,
    engine_model_availability,
    engine_supported_languages,
)
from worker_protocol_manifest import (
    MANIFEST_PATH as WORKER_PROTOCOL_MANIFEST_PATH,
    load_worker_protocol_manifest,
)

configure_offline_environment(MODEL_ASSET_MANIFEST)

WORKER_PROTOCOL_MANIFEST = load_worker_protocol_manifest(
    WORKER_PROTOCOL_MANIFEST_PATH,
    MODEL_ASSET_MANIFEST,
)
WORKER_PROTOCOL_VERSION = WORKER_PROTOCOL_MANIFEST["protocol_version"]
WORKER_LIMITS = WORKER_PROTOCOL_MANIFEST["limits"]
MAX_REQUEST_BYTES = WORKER_LIMITS["max_request_bytes"]
MAX_RESPONSE_BYTES = WORKER_LIMITS["max_response_bytes"]
MAX_FRAME_IMAGE_BYTES = WORKER_LIMITS["max_frame_bytes"]
MAX_FRAME_PIXELS = WORKER_LIMITS["max_frame_pixels"]
MAX_OPERATION_ID_LENGTH = WORKER_LIMITS["max_operation_id_length"]
WORKER_METHODS = list(WORKER_PROTOCOL_MANIFEST["methods"])
METHOD_RULES = {method["name"]: method for method in WORKER_METHODS}
SUPPORTED_WORKER_METHODS = [method["name"] for method in WORKER_METHODS]
ENGINE_MANIFESTS = list(WORKER_PROTOCOL_MANIFEST["engines"])


def _create_tesseract_engine(_language: str) -> Any:
    from ocr.tesseract import TesseractOCR

    tesseract_path = _configured_binary("tesseract")
    if tesseract_path is None:
        raise RuntimeError("Tesseract executable is not configured by the Electron main process")
    return TesseractOCR(tesseract_path)


def _create_paddleocr_engine(language: str) -> Any:
    from ocr.paddleocr_engine import PaddleOCREngine

    return PaddleOCREngine(language=language, use_gpu=True)


def _create_easyocr_engine(language: str) -> Any:
    from ocr.easyocr_engine import EasyOCREngine

    return EasyOCREngine(language=language, use_gpu=True)


def _create_trocr_engine(_language: str) -> Any:
    from ocr.trocr import TrOCREngine

    return TrOCREngine(use_gpu=True)


OCR_ENGINE_FACTORIES: Dict[str, Callable[[str], Any]] = {
    "tesseract": _create_tesseract_engine,
    "paddleocr": _create_paddleocr_engine,
    "easyocr": _create_easyocr_engine,
    "trocr": _create_trocr_engine,
}


def validate_ocr_engine_factories(
    factories: Dict[str, Callable[[str], Any]],
    engine_manifests: List[Dict[str, Any]],
) -> None:
    manifest_engines = {manifest["engine"] for manifest in engine_manifests}
    implementation_engines = set(factories)
    if implementation_engines != manifest_engines:
        missing = sorted(manifest_engines - implementation_engines)
        unknown = sorted(implementation_engines - manifest_engines)
        raise RuntimeError(
            "OCR implementation registry does not match the worker manifest: "
            f"missing={missing}, unknown={unknown}"
        )
    for engine, factory in factories.items():
        if not callable(factory):
            raise RuntimeError(f"OCR implementation for {engine} is not callable")


validate_ocr_engine_factories(OCR_ENGINE_FACTORIES, ENGINE_MANIFESTS)


def _module_available(module_name: str) -> bool:
    return importlib.util.find_spec(module_name) is not None


def _is_exact_absolute_path(value: str) -> bool:
    if "\0" in value or value == "/":
        return False
    path = Path(value)
    components = value.split("/")
    return path.is_absolute() and all(
        component not in {"", ".", ".."} for component in components[1:]
    )


def _configured_binary(binary: str) -> Optional[str]:
    if binary != "tesseract":
        raise RuntimeError(f"Worker manifest references unsupported executable: {binary}")

    if "NVC_TESSERACT_BIN" not in os.environ:
        return None

    configured = os.environ["NVC_TESSERACT_BIN"]
    if not configured:
        raise RuntimeError("NVC_TESSERACT_BIN must not be empty")

    configured_path = Path(configured)
    if not _is_exact_absolute_path(configured):
        raise RuntimeError("NVC_TESSERACT_BIN must be an exact absolute file path")
    try:
        configured_mode = configured_path.stat().st_mode
    except OSError as error:
        raise RuntimeError(
            f"Failed to inspect NVC_TESSERACT_BIN {configured_path}: {error}"
        ) from error
    if not stat.S_ISREG(configured_mode):
        raise RuntimeError(
            f"NVC_TESSERACT_BIN is not a regular file: {configured_path}"
        )
    return configured


def _engine_availability(manifest: Dict[str, Any]) -> tuple[bool, Optional[str]]:
    missing_modules = [
        module_name
        for module_name in manifest["python_modules"]
        if not _module_available(module_name)
    ]
    if missing_modules:
        return False, f"missing Python module(s): {', '.join(missing_modules)}"

    binary = manifest["binary"]
    if binary:
        try:
            configured_binary = _configured_binary(binary)
        except RuntimeError as error:
            return False, str(error)
        if configured_binary is None:
            return False, f"missing executable: {binary}"

    model_available, model_reason = engine_model_availability(
        manifest["engine"], MODEL_ASSET_MANIFEST
    )
    if not model_available:
        return False, model_reason

    return True, None


def _tesseract_installed_languages() -> set[str]:
    binary = _configured_binary("tesseract")
    if binary is None:
        raise RuntimeError("Tesseract executable is not configured")

    try:
        result = subprocess.run(
            [binary, "--list-langs"],
            check=True,
            capture_output=True,
            text=True,
            timeout=5,
        )
    except Exception as exc:
        raise RuntimeError(f"Failed to inspect Tesseract languages: {exc}") from exc

    lines = [line.strip() for line in result.stdout.splitlines() if line.strip()]
    return set(lines[1:] if lines and lines[0].lower().startswith("list of available") else lines)


def worker_capability_payload() -> Dict[str, Any]:
    engines: List[Dict[str, Any]] = []
    for manifest in ENGINE_MANIFESTS:
        available, unavailable_reason = _engine_availability(manifest)
        supported_languages = sorted(
            engine_supported_languages(manifest["engine"], MODEL_ASSET_MANIFEST)
        )
        if manifest["engine"] == "tesseract" and available:
            try:
                installed_languages = _tesseract_installed_languages()
            except RuntimeError as error:
                available = False
                unavailable_reason = str(error)
            else:
                supported_languages = [
                    language
                    for language in supported_languages
                    if language in installed_languages
                ]
                if not supported_languages:
                    available = False
                    unavailable_reason = "no supported Tesseract language data is installed"

        if not available:
            if not isinstance(unavailable_reason, str) or not unavailable_reason.strip():
                raise RuntimeError(
                    f"OCR engine {manifest['engine']} is unavailable without an exact reason"
                )
            supported_languages = []
        elif unavailable_reason is not None:
            raise RuntimeError(
                f"OCR engine {manifest['engine']} is available with an unavailable reason"
            )

        engines.append({
            "engine": manifest["engine"],
            "label": manifest["label"],
            "supported_languages": supported_languages,
            "gpu_accelerated": manifest["gpu_accelerated"],
            "default_engine": manifest["default_engine"],
            "recommended_use": manifest["recommended_use"],
            "available": available,
            "unavailable_reason": unavailable_reason,
        })

    return {
        "protocol_version": WORKER_PROTOCOL_VERSION,
        "worker_id": worker_id,
        "methods": SUPPORTED_WORKER_METHODS,
        "engines": engines,
        "limits": {
            "max_request_bytes": MAX_REQUEST_BYTES,
            "max_response_bytes": MAX_RESPONSE_BYTES,
            "max_frame_bytes": MAX_FRAME_IMAGE_BYTES,
            "max_frame_pixels": MAX_FRAME_PIXELS,
            "max_operation_id_length": MAX_OPERATION_ID_LENGTH,
        },
    }

worker_id: int = 0
logger: logging.Logger = None
dispatcher: Optional['OcrDispatcher'] = None
server = None  # JSON-RPC server instance


class OperationCancelled(RuntimeError):
    """Raised when an active worker operation is cancelled."""


class OperationState:
    """Mutable cancellation/progress state for one worker operation."""

    def __init__(self, operation_id: str, method: str):
        self.operation_id = operation_id
        self.method = method
        self.started_at = time.time()
        self.last_activity_at = self.started_at
        self.cancel_event = threading.Event()

    def mark_activity(self) -> None:
        self.last_activity_at = time.time()

    def as_dict(self) -> Dict[str, Any]:
        return {
            "operation_id": self.operation_id,
            "method": self.method,
            "started_at": self.started_at,
            "last_activity_at": self.last_activity_at,
            "cancel_requested": self.cancel_event.is_set(),
        }


ACTIVE_OPERATIONS: Dict[str, OperationState] = {}
ACTIVE_OPERATIONS_LOCK = threading.Lock()
OPERATION_METHODS = {
    method["name"] for method in WORKER_METHODS if method["operation"]
}


def register_operation(operation_id: str, method: str) -> OperationState:
    with ACTIVE_OPERATIONS_LOCK:
        if operation_id in ACTIVE_OPERATIONS:
            raise JsonRpcProtocolError(-32602, f"operation_id already active: {operation_id}")
        operation = OperationState(operation_id, method)
        ACTIVE_OPERATIONS[operation_id] = operation
        return operation


def unregister_operation(operation_id: str) -> None:
    with ACTIVE_OPERATIONS_LOCK:
        try:
            del ACTIVE_OPERATIONS[operation_id]
        except KeyError as error:
            raise RuntimeError(
                f"Worker operation is not registered: {operation_id}"
            ) from error


def get_operation(operation_id: str) -> Optional[OperationState]:
    with ACTIVE_OPERATIONS_LOCK:
        return ACTIVE_OPERATIONS.get(operation_id)


def cancel_operation(operation_id: str) -> bool:
    operation = get_operation(operation_id)
    if operation is None:
        return False
    operation.cancel_event.set()
    operation.mark_activity()
    return True


def operation_snapshot() -> List[Dict[str, Any]]:
    with ACTIVE_OPERATIONS_LOCK:
        return [operation.as_dict() for operation in ACTIVE_OPERATIONS.values()]


def raise_if_operation_cancelled(operation_id: str) -> None:
    operation = get_operation(operation_id)
    if operation is None:
        raise RuntimeError(f"Worker operation is not registered: {operation_id}")
    operation.mark_activity()
    if operation.cancel_event.is_set():
        raise OperationCancelled(f"Worker operation was cancelled: {operation_id}")


class OcrDispatcher:
    """
    Dispatcher for OCR engines.

    Lazy-loads OCR models on first use and caches them for subsequent requests.
    This avoids loading all models at startup, which would consume unnecessary memory.
    """

    def __init__(self):
        """Initialize dispatcher with no pre-loaded engines."""
        self._engines: Dict[str, Any] = {}
        self._ocr_lock = threading.RLock()
        logger.info("OCR dispatcher initialized (engines will be lazy-loaded)")

    def process(
        self,
        image_path: str,
        engine: str,
        language: str,
        operation_id: str,
    ) -> Dict[str, Any]:
        """
        Process an image with the specified OCR engine.

        Args:
            image_path: Path to a PNG or JPEG frame artifact
            engine: Exact OCR engine already validated from the worker manifest
            language: Language code (eng, spa, fra, etc.)

        Returns:
            Dictionary with:
                - text: Extracted text
                - confidence: Confidence score (0.0-1.0)
                - processing_time_ms: Time taken in milliseconds

        Raises:
            ValueError: If engine is unsupported or image decode fails
            RuntimeError: If OCR processing fails
        """
        start_time = time.time()
        raise_if_operation_cancelled(operation_id)

        try:
            frame_path = Path(image_path)
            frame_metadata = frame_path.stat()
            if not stat.S_ISREG(frame_metadata.st_mode):
                raise ValueError(f"Frame image is not a regular file: {frame_path}")
            frame_size = frame_metadata.st_size
            if frame_size > MAX_FRAME_IMAGE_BYTES:
                raise ValueError(
                    f"Frame image is too large: {frame_size} bytes "
                    f"(max {MAX_FRAME_IMAGE_BYTES})"
                )
            logger.debug(f"Loading frame image: {frame_path}")
            image_bytes = frame_path.read_bytes()
            image = self._decode_image(image_bytes)
            height, width = image.shape[:2]
            pixels = width * height
            if pixels > MAX_FRAME_PIXELS:
                raise ValueError(
                    f"Frame image has too many pixels: {width}x{height}={pixels} "
                    f"(max {MAX_FRAME_PIXELS})"
                )
            logger.debug(f"Image decoded: shape={image.shape}, dtype={image.dtype}")
            raise_if_operation_cancelled(operation_id)

        except OperationCancelled:
            raise
        except Exception as e:
            logger.error(f"Failed to decode image: {e}")
            raise ValueError(f"Image decode failed: {str(e)}")

        with self._ocr_lock:
            engine_adapter = self._ensure_engine_loaded(engine, language)

            try:
                raise_if_operation_cancelled(operation_id)
                result = engine_adapter.process(image, language)
                raise_if_operation_cancelled(operation_id)
                result = self._validate_ocr_result(result)

                # Add processing time
                processing_time = (time.time() - start_time) * 1000

                logger.debug(
                    f"OCR completed: engine={engine}, text_length={len(result['text'])}, "
                    f"confidence={result['confidence']:.2f}, time={processing_time:.1f}ms"
                )
                return {
                    "text": result["text"],
                    "confidence": result["confidence"],
                    "processing_time_ms": int(processing_time),
                }

            except OperationCancelled:
                raise
            except Exception as e:
                logger.error(f"OCR processing failed with {engine}: {e}", exc_info=True)
                raise RuntimeError(f"OCR engine '{engine}' failed: {str(e)}")

    @staticmethod
    def _validate_ocr_result(result: Any) -> Dict[str, Any]:
        if not isinstance(result, dict):
            raise TypeError("OCR engine result must be an object")

        expected_fields = {"text", "confidence"}
        actual_fields = set(result)
        if actual_fields != expected_fields:
            missing = sorted(expected_fields - actual_fields)
            unknown = sorted(actual_fields - expected_fields)
            raise ValueError(
                f"OCR engine result fields are invalid: missing={missing}, unknown={unknown}"
            )

        text = result["text"]
        if not isinstance(text, str):
            raise TypeError("OCR engine result text must be a string")

        confidence = result["confidence"]
        if isinstance(confidence, bool) or not isinstance(confidence, Real):
            raise TypeError("OCR engine result confidence must be numeric")
        confidence = float(confidence)
        if not math.isfinite(confidence) or not 0.0 <= confidence <= 1.0:
            raise ValueError(
                "OCR engine result confidence must be a finite value between 0.0 and 1.0"
            )

        return {"text": text, "confidence": confidence}

    def _decode_image(self, image_bytes: bytes) -> np.ndarray:
        """
        Decode image bytes to numpy array.

        Args:
            image_bytes: Raw image bytes (PNG, JPEG, etc.)

        Returns:
            Numpy array in RGB format (H, W, 3)
        """
        with Image.open(BytesIO(image_bytes)) as source_image:
            image_array = np.array(source_image.convert("RGB"))

        if (
            image_array.dtype != np.uint8
            or image_array.ndim != 3
            or image_array.shape[2] != 3
        ):
            raise ValueError(
                "Decoded frame must be an RGB uint8 array with shape (height, width, 3)"
            )

        return image_array

    def _ensure_engine_loaded(self, engine: str, language: str) -> Any:
        """
        Lazy-load the requested OCR engine if not already loaded.

        Args:
            engine: OCR engine name
            language: Canonical language validated for the current request

        Raises:
            ValueError: If engine is unsupported
        """
        if engine in self._engines:
            return self._engines[engine]

        try:
            factory = OCR_ENGINE_FACTORIES[engine]
        except KeyError as error:
            raise RuntimeError(
                f"OCR implementation registry is missing manifest engine {engine}"
            ) from error

        logger.info(f"Loading {engine} OCR engine...")
        load_start = time.time()
        engine_adapter = factory(language)
        self._engines[engine] = engine_adapter
        load_time = (time.time() - load_start) * 1000
        logger.info(f"{engine} loaded in {load_time:.1f}ms")
        return engine_adapter


class JsonRpcHandler:
    """
    Handler for JSON-RPC methods.

    This class exposes methods that can be called via JSON-RPC.
    All public methods are automatically exposed as RPC methods.
    """

    def __init__(self, dispatcher: OcrDispatcher):
        """
        Initialize RPC handler.

        Args:
            dispatcher: OCR dispatcher instance
        """
        self.dispatcher = dispatcher

    def ocr_process(
        self,
        operation_id: str,
        image_path: str,
        engine: str,
        language: str,
    ) -> Dict[str, Any]:
        """
        Process image with OCR engine.

        JSON-RPC method: ocr.process

        Args:
            image_path: Path to a PNG or JPEG frame artifact
            engine: Exact OCR engine already validated from the worker manifest
            language: Canonical language code validated from the request

        Returns:
            Dictionary with text, confidence, processing_time_ms
        """
        logger.debug(
            f"RPC: ocr.process(operation_id={operation_id}, engine={engine}, language={language})"
        )
        return self.dispatcher.process(image_path, engine, language, operation_id)

    def health_ping(self) -> Dict[str, Any]:
        """
        Health check endpoint.

        JSON-RPC method: ping

        Returns:
            Dictionary with the worker identity
        """
        logger.debug("RPC: ping()")
        return {
            "worker_id": worker_id
        }

    def worker_shutdown(self) -> Dict[str, Any]:
        """
        Graceful shutdown command.

        JSON-RPC method: shutdown

        Returns:
            Empty acknowledgement; JSON-RPC success is the shutdown acknowledgement
        """
        logger.info("RPC: shutdown() - Initiating graceful shutdown")

        # Schedule shutdown in a separate thread to allow the JSON-RPC response to flush.
        import threading

        def delayed_shutdown():
            time.sleep(0.2)
            if server:
                try:
                    logger.info("Closing worker server")
                    server.shutdown()
                    server.server_close()
                except Exception as e:
                    logger.error(f"Error during RPC shutdown cleanup: {e}")
            logger.info(f"Worker {worker_id} shutdown complete")
            os._exit(0)

        threading.Thread(target=delayed_shutdown, daemon=True).start()

        return {}

    def worker_capabilities(self) -> Dict[str, Any]:
        """
        Get worker protocol, method, engine, and limit capabilities.

        JSON-RPC method: worker.capabilities
        """
        logger.debug("RPC: worker.capabilities()")
        return worker_capability_payload()

    def worker_heartbeat(self) -> Dict[str, Any]:
        """
        Get worker readiness and active operation state.

        JSON-RPC method: worker.heartbeat
        """
        operations = operation_snapshot()
        return {
            "protocol_version": WORKER_PROTOCOL_VERSION,
            "worker_id": worker_id,
            "active_operation_count": len(operations),
            "active_operations": operations,
        }

    def worker_cancel(self, operation_id: str) -> Dict[str, Any]:
        """
        Request cooperative cancellation for an active operation.

        JSON-RPC method: worker.cancel
        """
        cancelled = cancel_operation(operation_id)
        logger.info(f"RPC: worker.cancel(operation_id={operation_id}) -> {cancelled}")
        return {
            "operation_id": operation_id,
            "cancelled": cancelled,
        }

class LineJsonRpcUnixServer(socketserver.ThreadingUnixStreamServer):
    """Line-delimited JSON-RPC 2.0 server over a Unix domain socket."""

    allow_reuse_address = True

    def __init__(self, socket_path: str, methods: Dict[str, Callable[..., Any]]):
        self.methods = methods
        super().__init__(socket_path, LineJsonRpcRequestHandler)


class LineJsonRpcRequestHandler(socketserver.StreamRequestHandler):
    """Handle one newline-delimited JSON-RPC request per connection."""

    max_line_bytes = MAX_REQUEST_BYTES

    def handle(self):
        raw_line = self.rfile.readline(self.max_line_bytes + 1)
        if len(raw_line) > self.max_line_bytes:
            self._write_response(self._error_response(None, -32600, "Request too large"))
            return

        if not raw_line:
            return

        request_id = None

        try:
            request = json.loads(raw_line.decode("utf-8"))
            request_id, method_name, params_envelope = self._validate_request_object(request)

            method = self.server.methods.get(method_name)
            if method is None:
                raise JsonRpcProtocolError(-32601, f"Method not found: {method_name}")

            params = self._decode_params_envelope(params_envelope)
            params = self._validate_method_params(method_name, params)
            if method_name in OPERATION_METHODS:
                operation_id = params["operation_id"]
                register_operation(operation_id, method_name)
                try:
                    result = method(**params)
                finally:
                    unregister_operation(operation_id)
            else:
                result = method(**params)

            self._write_response({
                "jsonrpc": "2.0",
                "result": result,
                "id": request_id,
            })

        except json.JSONDecodeError as exc:
            logger.warning(f"Invalid JSON-RPC payload: {exc}")
            self._write_response(self._error_response(request_id, -32700, "Parse error", str(exc)))
        except JsonRpcProtocolError as exc:
            logger.warning(f"JSON-RPC protocol error: {exc.message}")
            self._write_response(self._error_response(request_id, exc.code, exc.message))
        except OperationCancelled as exc:
            logger.info(f"JSON-RPC operation cancelled: {exc}")
            self._write_response(self._error_response(request_id, -32800, "Operation cancelled", str(exc)))
        except Exception as exc:
            logger.error(f"JSON-RPC handler error: {exc}", exc_info=True)
            self._write_response(self._error_response(request_id, -32603, "Internal error", str(exc)))

    @staticmethod
    def _validate_request_object(request: Any) -> tuple[int, str, Any]:
        if not isinstance(request, dict):
            raise JsonRpcProtocolError(-32600, "Request must be a JSON object")

        expected_fields = {"jsonrpc", "method", "params", "id"}
        actual_fields = set(request)
        if actual_fields != expected_fields:
            missing = sorted(expected_fields - actual_fields)
            unknown = sorted(actual_fields - expected_fields)
            details = []
            if missing:
                details.append(f"missing field(s): {', '.join(missing)}")
            if unknown:
                details.append(f"unknown field(s): {', '.join(unknown)}")
            raise JsonRpcProtocolError(-32600, f"Invalid request shape: {'; '.join(details)}")

        if request["jsonrpc"] != "2.0":
            raise JsonRpcProtocolError(-32600, "Invalid JSON-RPC version")

        method_name = request["method"]
        if not isinstance(method_name, str) or not method_name:
            raise JsonRpcProtocolError(-32600, "Method must be a non-empty string")

        request_id = request["id"]
        if (
            isinstance(request_id, bool)
            or not isinstance(request_id, int)
            or not 0 <= request_id <= 2**64 - 1
        ):
            raise JsonRpcProtocolError(-32600, "Request id must be an unsigned 64-bit integer")

        return request_id, method_name, request["params"]

    def _decode_params_envelope(self, params: Any) -> Dict[str, Any]:
        if not isinstance(params, dict):
            raise JsonRpcProtocolError(-32602, "Params must be a versioned object envelope")

        expected_fields = {"protocol_version", "payload"}
        actual_fields = set(params)
        if actual_fields != expected_fields:
            missing = sorted(expected_fields - actual_fields)
            unknown = sorted(actual_fields - expected_fields)
            details = []
            if missing:
                details.append(f"missing field(s): {', '.join(missing)}")
            if unknown:
                details.append(f"unknown field(s): {', '.join(unknown)}")
            raise JsonRpcProtocolError(-32602, f"Invalid params envelope: {'; '.join(details)}")

        version = params["protocol_version"]
        if type(version) is not int or version != WORKER_PROTOCOL_VERSION:
            raise JsonRpcProtocolError(
                -32602,
                f"Unsupported worker protocol version: {version}",
            )

        payload = params["payload"]
        if not isinstance(payload, dict):
            raise JsonRpcProtocolError(-32602, "Envelope payload must be an object")
        return payload

    def _validate_method_params(self, method_name: str, params: Any) -> Dict[str, Any]:
        if not isinstance(params, dict):
            raise JsonRpcProtocolError(-32602, f"{method_name} params must be an object")
        if method_name not in METHOD_RULES:
            raise JsonRpcProtocolError(-32601, f"Method not found: {method_name}")

        allowed_params = self._allowed_params(method_name)
        self._reject_unknown_params(method_name, params, allowed_params)
        required_params = set(METHOD_RULES[method_name]["required_params"])
        missing_params = required_params - set(params)
        if missing_params:
            raise JsonRpcProtocolError(
                -32602,
                f"{method_name} missing required param(s): {', '.join(sorted(missing_params))}",
            )

        if not METHOD_RULES[method_name]["allowed_params"]:
            return params

        if method_name == "worker.cancel":
            self._require_operation_id(params)
            return params

        if method_name == "ocr.process":
            self._require_operation_id(params)
            image_path = self._require_str(params, "image_path")
            if not _is_exact_absolute_path(image_path):
                raise JsonRpcProtocolError(
                    -32602,
                    "image_path must be an exact absolute file path",
                )
            engine = params["engine"]
            self._validate_engine(engine)
            params["language"] = self._validate_language(
                engine,
                params["language"],
            )
            return params

        raise JsonRpcProtocolError(-32601, f"Method not found: {method_name}")

    @staticmethod
    def _allowed_params(method_name: str) -> set[str]:
        return set(METHOD_RULES[method_name]["allowed_params"])

    @staticmethod
    def _reject_unknown_params(method_name: str, params: Dict[str, Any], allowed: set[str]) -> None:
        unknown = set(params.keys()) - allowed
        if unknown:
            raise JsonRpcProtocolError(
                -32602,
                f"{method_name} received unknown param(s): {', '.join(sorted(unknown))}",
            )

    @staticmethod
    def _require_str(params: Dict[str, Any], field: str) -> str:
        value = params.get(field)
        if not isinstance(value, str) or not value.strip():
            raise JsonRpcProtocolError(-32602, f"{field} must be a non-empty string")
        return value

    @staticmethod
    def _require_operation_id(params: Dict[str, Any]) -> str:
        operation_id = LineJsonRpcRequestHandler._require_str(params, "operation_id")
        if len(operation_id) > MAX_OPERATION_ID_LENGTH:
            raise JsonRpcProtocolError(
                -32602,
                f"operation_id must be at most {MAX_OPERATION_ID_LENGTH} characters",
            )
        allowed = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.:")
        if any(character not in allowed for character in operation_id):
            raise JsonRpcProtocolError(-32602, "operation_id contains unsupported characters")
        return operation_id

    @staticmethod
    def _validate_engine(value: Any) -> None:
        engine_names = {manifest["engine"] for manifest in ENGINE_MANIFESTS}
        if type(value) is not str or value not in engine_names:
            raise JsonRpcProtocolError(-32602, f"Unsupported OCR engine: {value}")

    @staticmethod
    def _validate_language(engine: str, value: Any) -> str:
        if (
            type(value) is not str
            or not value
            or value.strip() != value
            or value.lower() != value
        ):
            raise JsonRpcProtocolError(
                -32602,
                "language must be a nonblank whitespace-exact lowercase string",
            )
        manifest = next(item for item in ENGINE_MANIFESTS if item["engine"] == engine)
        capability = next(
            item for item in worker_capability_payload()["engines"] if item["engine"] == engine
        )
        if not capability["available"]:
            reason = capability["unavailable_reason"]
            if not isinstance(reason, str) or not reason.strip():
                raise JsonRpcProtocolError(
                    -32603,
                    f"OCR engine '{engine}' availability is missing its failure reason",
                )
            raise JsonRpcProtocolError(
                -32602,
                f"OCR engine '{engine}' is not available: {reason}",
            )
        language = value
        aliases = manifest["language_aliases"]
        canonical_language = aliases[language] if language in aliases else language
        if canonical_language not in capability["supported_languages"]:
            raise JsonRpcProtocolError(
                -32602,
                f"Language '{value}' is not supported by engine '{engine}'",
            )
        return canonical_language

    def _write_response(self, response: Dict[str, Any]):
        self._validate_response_object(response)
        encoded = json.dumps(response, separators=(",", ":")).encode("utf-8")
        if len(encoded) + 1 > MAX_RESPONSE_BYTES:
            bounded_response = self._error_response(
                response["id"],
                -32603,
                "Response exceeds worker protocol size limit",
            )
            self._validate_response_object(bounded_response)
            encoded = json.dumps(
                bounded_response,
                separators=(",", ":"),
            ).encode("utf-8")
            if len(encoded) + 1 > MAX_RESPONSE_BYTES:
                raise RuntimeError(
                    "Worker protocol size-limit error exceeds max_response_bytes"
                )
        self.wfile.write(encoded + b"\n")
        self.wfile.flush()

    @staticmethod
    def _validate_response_object(response: Any) -> None:
        if not isinstance(response, dict):
            raise RuntimeError("Worker response must be a JSON object")

        has_result = "result" in response
        has_error = "error" in response
        if has_result == has_error:
            raise RuntimeError("Worker response must contain exactly one of result or error")

        payload_field = "result" if has_result else "error"
        expected_fields = {"jsonrpc", "id", payload_field}
        actual_fields = set(response)
        if actual_fields != expected_fields:
            missing = sorted(expected_fields - actual_fields)
            unknown = sorted(actual_fields - expected_fields)
            raise RuntimeError(
                "Worker response fields are invalid: "
                f"missing={missing}, unknown={unknown}"
            )
        if response["jsonrpc"] != "2.0":
            raise RuntimeError("Worker response jsonrpc must be exactly '2.0'")

        request_id = response["id"]
        if request_id is not None and (
            isinstance(request_id, bool)
            or not isinstance(request_id, int)
            or not 0 <= request_id <= 2**64 - 1
        ):
            raise RuntimeError("Worker response id must be null or an unsigned 64-bit integer")

        if has_result and request_id is None:
            raise RuntimeError("Worker success response must have a concrete request id")

        if has_error:
            error = response["error"]
            if not isinstance(error, dict):
                raise RuntimeError("Worker response error must be an object")
            allowed_error_fields = {"code", "message", "data"}
            required_error_fields = {"code", "message"}
            if not required_error_fields.issubset(error) or not set(error).issubset(
                allowed_error_fields
            ):
                raise RuntimeError("Worker response error fields are invalid")
            if isinstance(error["code"], bool) or not isinstance(error["code"], int):
                raise RuntimeError("Worker response error code must be an integer")
            if not isinstance(error["message"], str) or not error["message"]:
                raise RuntimeError("Worker response error message must be a non-empty string")

    @staticmethod
    def _error_response(
        request_id: Any,
        code: int,
        message: str,
        data: Optional[Any] = None
    ) -> Dict[str, Any]:
        error = {
            "code": code,
            "message": message,
        }
        if data is not None:
            error["data"] = data
        return {
            "jsonrpc": "2.0",
            "error": error,
            "id": request_id,
        }


class JsonRpcProtocolError(Exception):
    """Structured JSON-RPC protocol error."""

    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def create_unix_socket_server(socket_path: str, dispatcher: OcrDispatcher):
    """
    Create a JSON-RPC server listening on a Unix domain socket.

    Args:
        socket_path: Path to Unix socket file
        dispatcher: OCR dispatcher instance

    Returns:
        Configured JSON-RPC server instance
    """
    # Electron owns socket-directory creation and stale-node cleanup. Binding must
    # fail exactly if that lifecycle boundary was not satisfied.
    logger.info(f"Creating Unix socket at {socket_path}")

    handler = JsonRpcHandler(dispatcher)
    methods = {
        "ping": handler.health_ping,
        "shutdown": handler.worker_shutdown,
        "worker.capabilities": handler.worker_capabilities,
        "worker.heartbeat": handler.worker_heartbeat,
        "worker.cancel": handler.worker_cancel,
        "ocr.process": handler.ocr_process,
    }
    validate_registered_worker_methods(methods)

    server = LineJsonRpcUnixServer(socket_path, methods)

    # Set socket permissions (read/write for owner only)
    os.chmod(socket_path, 0o600)

    logger.info(f"JSON-RPC server configured with {len(methods)} methods")

    return server


def validate_registered_worker_methods(methods: Dict[str, Callable[..., Any]]) -> None:
    registered = set(methods)
    declared = set(SUPPORTED_WORKER_METHODS)
    if registered != declared:
        missing = sorted(declared - registered)
        undeclared = sorted(registered - declared)
        details = []
        if missing:
            details.append(f"missing method(s): {', '.join(missing)}")
        if undeclared:
            details.append(f"undeclared method(s): {', '.join(undeclared)}")
        raise RuntimeError(
            f"registered worker methods do not match the protocol manifest: {'; '.join(details)}"
        )
    non_callable = sorted(name for name, method in methods.items() if not callable(method))
    if non_callable:
        raise RuntimeError(
            "registered worker method(s) are not callable: " + ", ".join(non_callable)
        )


def shutdown_handler(signum, frame):
    """
    Handle shutdown signals (SIGTERM, SIGINT).

    Performs graceful cleanup:
    - Close server socket
    - Log shutdown
    - Exit with code 0

    Electron supervises the worker process and owns socket-file cleanup.
    """
    global server

    signal_name = "SIGTERM" if signum == signal.SIGTERM else "SIGINT"
    logger.info(f"Received {signal_name}, shutting down gracefully...")

    # Close server
    if server:
        try:
            logger.info("Closing worker server")
            server.server_close()
        except Exception as e:
            logger.error(f"Error during server cleanup: {e}")

    logger.info(f"Worker {worker_id} shutdown complete")
    sys.exit(0)


def setup_logging(log_level: str, worker_id: int):
    """
    Configure logging with custom format including worker ID.

    Args:
        log_level: Log level (DEBUG, INFO, WARNING, ERROR)
        worker_id: Worker ID number
    """
    global logger

    # Create custom formatter with worker ID
    class WorkerFormatter(logging.Formatter):
        def format(self, record):
            record.worker_id = worker_id
            return super().format(record)

    # Configure root logger
    root_logger = logging.getLogger()
    root_logger.setLevel(getattr(logging, log_level.upper()))

    # Remove existing handlers
    for handler in root_logger.handlers[:]:
        root_logger.removeHandler(handler)

    # Create console handler with custom formatter
    console_handler = logging.StreamHandler(sys.stdout)
    formatter = WorkerFormatter(
        '%(asctime)s - Worker[%(worker_id)s] - %(name)s - %(levelname)s - %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S'
    )
    console_handler.setFormatter(formatter)
    root_logger.addHandler(console_handler)

    # Get module logger
    logger = logging.getLogger('nvc.ml.worker')

    # Suppress verbose third-party loggers
    logging.getLogger('PIL').setLevel(logging.WARNING)
    logging.getLogger('urllib3').setLevel(logging.WARNING)


def main():
    """
    Main entry point for ML worker process.

    Parses arguments, sets up logging, creates dispatcher,
    starts JSON-RPC server, and handles shutdown signals.
    """
    global worker_id, logger, dispatcher, server

    # Parse command-line arguments
    parser = argparse.ArgumentParser(
        description='NVC Subtitle Toolkit - ML Worker Process',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  %(prog)s --worker-id 0 --socket /tmp/nvc-worker-0.sock
  %(prog)s --worker-id 1 --socket /tmp/nvc-worker-1.sock --log-level DEBUG
        """
    )
    parser.add_argument(
        '--worker-id',
        type=int,
        required=True,
        help='Worker ID (0-7)'
    )
    parser.add_argument(
        '--socket',
        type=str,
        required=True,
        help='Unix socket path for JSON-RPC communication'
    )
    parser.add_argument(
        '--log-level',
        type=str,
        default='INFO',
        choices=['DEBUG', 'INFO', 'WARNING', 'ERROR'],
        help='Logging level (default: INFO)'
    )

    args = parser.parse_args()

    # Set global worker ID
    worker_id = args.worker_id

    # Setup logging
    setup_logging(args.log_level, worker_id)

    # Log startup
    logger.info("=" * 60)
    logger.info(f"NVC ML Worker {worker_id} starting...")
    logger.info(f"Socket: {args.socket}")
    logger.info(f"Log level: {args.log_level}")
    logger.info(f"PID: {os.getpid()}")
    logger.info("=" * 60)

    # Register signal handlers for graceful shutdown
    signal.signal(signal.SIGTERM, shutdown_handler)
    signal.signal(signal.SIGINT, shutdown_handler)
    logger.debug("Signal handlers registered (SIGTERM, SIGINT)")

    try:
        # Create OCR dispatcher
        logger.info("Initializing OCR dispatcher...")
        dispatcher = OcrDispatcher()

        # Create JSON-RPC server
        logger.info("Starting JSON-RPC server...")
        server = create_unix_socket_server(args.socket, dispatcher)

        # Server ready
        logger.info("=" * 60)
        logger.info(f"Worker {worker_id} READY - Listening on {args.socket}")
        logger.info("=" * 60)

        # Serve forever (blocks until shutdown signal)
        server.serve_forever()

    except KeyboardInterrupt:
        logger.info("Received KeyboardInterrupt")
        shutdown_handler(signal.SIGINT, None)

    except Exception as e:
        logger.critical(f"Fatal error in worker {worker_id}: {e}", exc_info=True)
        sys.exit(1)


if __name__ == '__main__':
    main()
