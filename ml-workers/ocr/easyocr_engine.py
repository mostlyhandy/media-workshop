"""
EasyOCR Engine for NVC Subtitle Toolkit

This module adapts the exact local EasyOCR assets and languages declared by
ocr_model_assets.v1.json. Runtime downloads are disabled.

Dependencies:
- easyocr (EasyOCR library)
- torch (PyTorch)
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

class EasyOCREngine:
    """
    EasyOCR engine wrapper for subtitle text recognition.

    Attributes:
        use_gpu (bool): Whether GPU acceleration is enabled
        reader: EasyOCR Reader instance
        current_languages (list): Currently loaded language models
    """

    def __init__(self, language: str, use_gpu: bool):
        """
        Initialize EasyOCR engine.

        Args:
            language: Canonical language for the first OCR request
            use_gpu: Whether to use GPU acceleration
        Raises:
            ImportError: If EasyOCR is not installed
            RuntimeError: If initialization fails
        """
        self.use_gpu = use_gpu
        self._model_paths = require_engine_model_paths("easyocr", MODEL_ASSET_MANIFEST)
        self._supported_languages = engine_supported_languages(
            "easyocr", MODEL_ASSET_MANIFEST
        )
        self._model_storage_directory = str(self._model_paths["model_storage"])

        try:
            import easyocr
        except ImportError as e:
            raise ImportError(
                "EasyOCR not installed.\n"
                "Install with: pip install easyocr\n"
                f"Error: {e}"
            )

        self._easyocr = easyocr

        self.current_languages = [self._map_supported_language(language)]

        logger.info(f"Initializing EasyOCR (gpu={use_gpu}, langs={self.current_languages})")

        load_start = time.time()

        try:
            # Initialize EasyOCR Reader
            # verbose=False to suppress download messages
            self.reader = easyocr.Reader(
                self.current_languages,
                gpu=use_gpu,
                verbose=False,
                model_storage_directory=self._model_storage_directory,
                download_enabled=False,
            )
        except Exception as e:
            raise RuntimeError(f"Failed to initialize EasyOCR: {e}")

        load_time = (time.time() - load_start) * 1000
        logger.info(f"EasyOCR initialized in {load_time:.0f}ms")

    def _ensure_languages(self, language: str):
        """
        Ensure the correct language model is loaded.

        EasyOCR requires reinitialization when changing languages.

        Args:
            language: Requested language code
        """
        mapped_lang = self._map_supported_language(language)

        requested_languages = [mapped_lang]
        if requested_languages != self.current_languages:
            logger.info(
                f"Switching EasyOCR language: {self.current_languages} -> "
                f"{requested_languages}"
            )

            self.reader = self._easyocr.Reader(
                requested_languages,
                gpu=self.use_gpu,
                verbose=False,
                model_storage_directory=self._model_storage_directory,
                download_enabled=False,
            )
            self.current_languages = requested_languages

    def _map_supported_language(self, language: str) -> str:
        if language not in self._supported_languages:
            supported = ", ".join(sorted(self._supported_languages))
            raise ValueError(
                f"EasyOCR language '{language}' is not available in local model assets. "
                f"Supported languages: {supported}"
            )
        return engine_runtime_language("easyocr", language, MODEL_ASSET_MANIFEST)

    def _parse_result(self, result: List) -> tuple:
        """
        Parse EasyOCR result format.

        EasyOCR returns results in format:
        [(bbox, text, confidence), ...]

        Args:
            result: Raw EasyOCR output

        Returns:
            Tuple of (text, confidence)
        """
        if not result:
            return "", 0.0

        texts = []
        confidences = []

        for detection in result:
            if len(detection) >= 3:
                bbox, text, conf = detection[0], detection[1], detection[2]
                if text.strip():
                    texts.append(text.strip())
                    confidences.append(conf)

        # Combine text
        combined_text = " ".join(texts)

        # Calculate weighted average confidence
        if confidences:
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
        Process image with EasyOCR.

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
            self._ensure_languages(language)
            logger.debug(f"Processing image: shape={image.shape}, dtype={image.dtype}")

            # Run OCR
            # detail=1: Return bounding boxes
            # paragraph=False: Don't merge into paragraphs (better for subtitles)
            result = self.reader.readtext(
                image,
                detail=1,
                paragraph=False
            )

            # Parse result
            text, confidence = self._parse_result(result)

            # Calculate processing time
            processing_time_ms = int((time.time() - start_time) * 1000)

            logger.debug(
                f"EasyOCR completed: text_length={len(text)}, confidence={confidence:.2%}, "
                f"time={processing_time_ms}ms"
            )

            return {
                "text": text,
                "confidence": confidence,
            }

        except Exception as e:
            processing_time_ms = int((time.time() - start_time) * 1000)
            logger.error(f"EasyOCR processing failed: {e}", exc_info=True)

            raise RuntimeError(
                f"EasyOCR failed after {processing_time_ms}ms: {e}"
            ) from e
