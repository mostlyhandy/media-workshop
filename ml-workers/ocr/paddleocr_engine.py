"""
PaddleOCR Engine for NVC Subtitle Toolkit

This module adapts the exact local PaddleOCR assets and languages declared by
ocr_model_assets.v1.json. It never downloads or substitutes model assets.

Dependencies:
- paddleocr (PaddlePaddle OCR library)
- paddlepaddle (Deep learning framework)
- Pillow (image handling)
- numpy (array processing)
"""

import logging
import time
from typing import Dict, Any, List

import numpy as np

from ocr.model_assets import (
    MODEL_ASSET_MANIFEST,
    engine_runtime_language,
    engine_supported_languages,
    require_engine_model_paths,
)

logger = logging.getLogger(__name__)

class PaddleOCREngine:
    """
    PaddleOCR engine wrapper for subtitle text recognition.

    Attributes:
        use_gpu (bool): Whether GPU acceleration is enabled
        ocr: PaddleOCR instance
        current_language (str): Currently loaded language model
    """

    def __init__(self, language: str, use_gpu: bool):
        """
        Initialize PaddleOCR engine.

        Args:
            language: Canonical language for the first OCR request
            use_gpu: Whether to use GPU acceleration
        Raises:
            ImportError: If PaddleOCR is not installed
            RuntimeError: If initialization fails
        """
        self.use_gpu = use_gpu
        self._model_paths = require_engine_model_paths("paddleocr", MODEL_ASSET_MANIFEST)
        self._supported_languages = engine_supported_languages(
            "paddleocr", MODEL_ASSET_MANIFEST
        )
        self._use_angle_cls = "classifier" in self._model_paths

        try:
            from paddleocr import PaddleOCR
        except ImportError as e:
            raise ImportError(
                "PaddleOCR not installed.\n"
                "Install with: pip install paddleocr paddlepaddle\n"
                f"Error: {e}"
            )

        self._PaddleOCR = PaddleOCR

        self.current_language = self._map_supported_language(language)

        logger.info(f"Initializing PaddleOCR (gpu={use_gpu}, lang={self.current_language})")

        load_start = time.time()

        try:
            # Initialize PaddleOCR
            # use_angle_cls: Enable text angle classification
            # det: Enable text detection
            # rec: Enable text recognition
            # show_log: Disable verbose logging
            self.ocr = PaddleOCR(
                use_angle_cls=self._use_angle_cls,
                lang=self.current_language,
                use_gpu=use_gpu,
                show_log=False,
                det=True,
                rec=True,
                **self._model_kwargs(),
            )
        except Exception as e:
            raise RuntimeError(f"Failed to initialize PaddleOCR: {e}")

        load_time = (time.time() - load_start) * 1000
        logger.info(f"PaddleOCR initialized in {load_time:.0f}ms")

    def _ensure_language(self, language: str):
        """
        Ensure the correct language model is loaded.

        PaddleOCR requires reinitialization when changing languages.
        This method checks if we need to reload the model.

        Args:
            language: Requested language code
        """
        mapped_lang = self._map_supported_language(language)

        if mapped_lang != self.current_language:
            logger.info(f"Switching PaddleOCR language: {self.current_language} -> {mapped_lang}")

            self.ocr = self._PaddleOCR(
                use_angle_cls=self._use_angle_cls,
                lang=mapped_lang,
                use_gpu=self.use_gpu,
                show_log=False,
                det=True,
                rec=True,
                **self._model_kwargs(),
            )
            self.current_language = mapped_lang

    def _map_supported_language(self, language: str) -> str:
        if language not in self._supported_languages:
            supported = ", ".join(sorted(self._supported_languages))
            raise ValueError(
                f"PaddleOCR language '{language}' is not available in local model assets. "
                f"Supported languages: {supported}"
            )
        return engine_runtime_language("paddleocr", language, MODEL_ASSET_MANIFEST)

    def _model_kwargs(self) -> Dict[str, str]:
        kwargs = {
            "det_model_dir": str(self._model_paths["detector"]),
            "rec_model_dir": str(self._model_paths["recognizer"]),
        }
        if "classifier" in self._model_paths:
            kwargs["cls_model_dir"] = str(self._model_paths["classifier"])
        return kwargs

    def _parse_result(self, result: List) -> tuple:
        """
        Parse PaddleOCR result format.

        PaddleOCR returns results in format:
        [[[box], (text, confidence)], ...]

        Args:
            result: Raw PaddleOCR output

        Returns:
            Tuple of (text, confidence)
        """
        if not result or not result[0]:
            return "", 0.0

        texts = []
        confidences = []

        for line in result[0]:
            if len(line) >= 2:
                text_info = line[1]
                if isinstance(text_info, tuple) and len(text_info) >= 2:
                    text, conf = text_info[0], text_info[1]
                    if text.strip():
                        texts.append(text.strip())
                        confidences.append(conf)

        # Combine text lines
        combined_text = " ".join(texts)

        # Calculate weighted average confidence
        if confidences:
            # Weight by text length
            total_chars = sum(len(t) for t in texts)
            if total_chars > 0:
                weighted_conf = sum(
                    conf * len(text) / total_chars
                    for conf, text in zip(confidences, texts)
                )
            else:
                weighted_conf = sum(confidences) / len(confidences)
        else:
            weighted_conf = 0.0

        return combined_text, weighted_conf

    def process(self, image: np.ndarray, language: str) -> Dict[str, Any]:
        """
        Process image with PaddleOCR.

        Args:
            image: Dispatcher-validated RGB uint8 array with shape (H, W, 3)
            language: Language code (eng, spa, fra, etc.)

        Returns:
            Dictionary containing:
                - text (str): Extracted text
                - confidence (float): Confidence score 0.0-1.0

        Raises:
            ValueError: If image is invalid
            RuntimeError: If OCR processing fails
        """
        start_time = time.time()

        try:
            # Ensure correct language model is loaded
            self._ensure_language(language)

            logger.debug(f"Processing image: shape={image.shape}, dtype={image.dtype}")

            # Run OCR
            result = self.ocr.ocr(image, cls=True)

            # Parse result
            text, confidence = self._parse_result(result)

            # Calculate processing time
            processing_time_ms = int((time.time() - start_time) * 1000)

            logger.debug(
                f"PaddleOCR completed: text_length={len(text)}, confidence={confidence:.2%}, "
                f"time={processing_time_ms}ms"
            )

            return {
                "text": text,
                "confidence": confidence,
            }

        except Exception as e:
            processing_time_ms = int((time.time() - start_time) * 1000)
            logger.error(f"PaddleOCR processing failed: {e}", exc_info=True)

            raise RuntimeError(
                f"PaddleOCR failed after {processing_time_ms}ms: {e}"
            ) from e
