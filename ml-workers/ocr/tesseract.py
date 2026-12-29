"""
Tesseract OCR Engine for NVC Subtitle Toolkit

This module provides a Tesseract adapter for prepared subtitle frame artifacts.
Supported language policy comes from ocr_model_assets.v1.json and live installed
tessdata capability discovery.

Dependencies:
- pytesseract (Python wrapper)
- Pillow (image handling)
- numpy (array processing)
- Tesseract binary supplied by packaged resources or explicit development setup
"""

import logging
import time
from typing import Dict, Any

import numpy as np
from PIL import Image
import pytesseract

from ocr.model_assets import (
    MODEL_ASSET_MANIFEST,
    engine_runtime_language,
    engine_supported_languages,
)

logger = logging.getLogger(__name__)

class TesseractOCR:
    """
    Tesseract OCR engine wrapper for prepared subtitle frame inference.

    Configuration:
    - PSM 6: Assume one uniform text block
    - OEM 1: Use the LSTM engine
    - Confidence scoring: Per-word confidence aggregation

    Attributes:
        tesseract_path (str): Path to tesseract binary
        available_languages (set): Set of installed language data
    """

    def __init__(self, tesseract_path: str):
        """
        Initialize Tesseract OCR engine.

        Raises:
            ImportError: If Tesseract is not installed on the system
            RuntimeError: If Tesseract version check fails
        """
        if type(tesseract_path) is not str or not tesseract_path:
            raise ValueError("tesseract_path must be a non-empty string")
        self.tesseract_path = tesseract_path

        # Set tesseract command path (in case pytesseract can't find it)
        pytesseract.pytesseract.tesseract_cmd = self.tesseract_path

        # Verify installation by getting version
        try:
            version = pytesseract.get_tesseract_version()
            logger.info(f"Tesseract OCR initialized: version {version} at {self.tesseract_path}")
        except Exception as e:
            raise RuntimeError(f"Failed to get Tesseract version: {e}")

        # Get available languages
        self.available_languages = self._get_available_languages()
        self._supported_languages = engine_supported_languages(
            "tesseract", MODEL_ASSET_MANIFEST
        )
        logger.info(f"Available Tesseract languages: {sorted(self.available_languages)}")

    def _get_available_languages(self) -> set:
        """
        Get list of installed Tesseract language data.

        Returns:
            Set of language codes (e.g., {'eng', 'spa', 'fra'})
        """
        try:
            langs = pytesseract.get_languages(config='')
        except Exception as e:
            raise RuntimeError(
                f"Failed to retrieve Tesseract language data: {e}"
            ) from e
        return set(langs)

    def _validate_language(self, language: str) -> str:
        """
        Validate the canonical language code.

        Args:
            language: Requested language code

        Returns:
            Validated Tesseract language code
        """
        lang = language

        if lang not in self._supported_languages:
            raise ValueError(f"Unsupported Tesseract language: {language}")

        tesseract_lang = engine_runtime_language(
            "tesseract", lang, MODEL_ASSET_MANIFEST
        )

        # Check if language data is installed
        if tesseract_lang not in self.available_languages:
            raise ValueError(
                f"Tesseract language data '{tesseract_lang}' is not installed. "
                f"Install with: brew install tesseract-lang"
            )

        return tesseract_lang

    def _calculate_confidence(self, data: Dict) -> float:
        """
        Calculate weighted confidence score from Tesseract output.

        Args:
            data: pytesseract.image_to_data output as dictionary

        Returns:
            Confidence score from 0.0 to 1.0
        """
        confidences = []
        text_lengths = []

        # Extract confidence scores for each word
        for i, conf in enumerate(data['conf']):
            # Skip invalid confidence values (-1 means no text detected)
            if conf == -1:
                continue

            text = data['text'][i].strip()
            if text:  # Only count non-empty text
                confidences.append(float(conf))
                text_lengths.append(len(text))

        # If no text detected, return 0
        if not confidences:
            return 0.0

        # Calculate weighted average (longer text = more weight)
        if text_lengths:
            total_length = sum(text_lengths)
            weighted_conf = sum(
                conf * length / total_length
                for conf, length in zip(confidences, text_lengths)
            )
        else:
            weighted_conf = sum(confidences) / len(confidences)

        # Convert from 0-100 scale to 0.0-1.0 scale
        return weighted_conf / 100.0

    def process(self, image: np.ndarray, language: str) -> Dict[str, Any]:
        """
        Process image with Tesseract OCR.

        This is the main entry point for OCR processing. It handles:
        - Language validation
        - Image preprocessing
        - OCR execution with the configured PSM/OEM policy
        - Confidence calculation
        - Error handling

        Args:
            image: Dispatcher-validated RGB uint8 array with shape (H, W, 3)
            language: ISO 639-2 language code (eng, spa, fra, etc.)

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
            # Validate the manifest-backed language
            validated_language = self._validate_language(language)

            pil_image = Image.fromarray(image)

            logger.debug(
                f"Processing image: size={pil_image.size}, mode={pil_image.mode}, "
                f"language={validated_language}"
            )

            # Tesseract configuration
            # PSM 6 selects one uniform text block; OEM 1 selects the LSTM engine.
            config = '--psm 6 --oem 1'

            # Get detailed OCR data with confidence scores
            ocr_data = pytesseract.image_to_data(
                pil_image,
                lang=validated_language,
                config=config,
                output_type=pytesseract.Output.DICT
            )

            # Extract text
            text = pytesseract.image_to_string(
                pil_image,
                lang=validated_language,
                config=config
            ).strip()

            # Calculate confidence
            confidence = self._calculate_confidence(ocr_data)

            # Calculate processing time
            processing_time_ms = int((time.time() - start_time) * 1000)

            logger.debug(
                f"OCR completed: text_length={len(text)}, confidence={confidence:.2%}, "
                f"time={processing_time_ms}ms"
            )

            return {
                "text": text,
                "confidence": confidence,
            }

        except Exception as e:
            processing_time_ms = int((time.time() - start_time) * 1000)
            logger.error(f"Tesseract OCR failed: {e}", exc_info=True)

            raise RuntimeError(
                f"Tesseract OCR failed after {processing_time_ms}ms: {e}"
            ) from e
