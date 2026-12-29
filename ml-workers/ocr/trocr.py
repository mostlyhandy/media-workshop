"""
TrOCR Engine for NVC Subtitle Toolkit

This module adapts the one checksummed local TrOCR model declared by
ocr_model_assets.v1.json. It does not select, download, or substitute models.

Dependencies:
- transformers (Hugging Face)
- torch (PyTorch with MPS support on Apple Silicon)
- Pillow (image handling)
- numpy (array processing)
"""

import logging
import time
from typing import Dict, Any

import numpy as np
from PIL import Image

from ocr.model_assets import (
    MODEL_ASSET_MANIFEST,
    engine_manifest,
    require_engine_model_paths,
)

logger = logging.getLogger(__name__)

class TrOCREngine:
    """
    TrOCR engine wrapper for the one manifest-owned local model.

    Uses Microsoft's TrOCR model which combines:
    - Vision Transformer (ViT) encoder for image understanding
    - Text Transformer decoder for text generation

    Attributes:
        model_version (str): Manifest-owned model version
        device (str): Compute device (mps, cuda, or cpu)
        processor: TrOCR processor for image preprocessing
        model: TrOCR model for inference
    """

    def __init__(self, use_gpu: bool):
        """
        Initialize TrOCR engine.

        Args:
            use_gpu: Whether to use GPU acceleration (MPS on Mac, CUDA on Linux/Windows)
        Raises:
            ImportError: If required packages are not installed
            RuntimeError: If model loading fails
        """
        model_paths = require_engine_model_paths("trocr", MODEL_ASSET_MANIFEST)
        self.model_path = model_paths["model"]
        self.model_version = engine_manifest("trocr", MODEL_ASSET_MANIFEST)["version"]

        try:
            import torch
            from transformers import TrOCRProcessor, VisionEncoderDecoderModel
        except ImportError as e:
            raise ImportError(
                "TrOCR dependencies not installed.\n"
                "Install with: pip install transformers torch\n"
                f"Error: {e}"
            )

        # Determine compute device
        if use_gpu:
            if torch.backends.mps.is_available():
                self.device = "mps"
                logger.info("TrOCR using MPS (Apple Silicon GPU)")
            elif torch.cuda.is_available():
                self.device = "cuda"
                logger.info("TrOCR using CUDA GPU")
            else:
                self.device = "cpu"
                logger.warning("No GPU available, TrOCR falling back to CPU")
        else:
            self.device = "cpu"
            logger.info("TrOCR using CPU (GPU disabled)")

        logger.info(
            f"Loading TrOCR model {self.model_version} from {self.model_path}"
        )

        # Load processor and model
        load_start = time.time()

        try:
            self.processor = TrOCRProcessor.from_pretrained(
                self.model_path,
                local_files_only=True,
            )
            self.model = VisionEncoderDecoderModel.from_pretrained(
                self.model_path,
                local_files_only=True,
            )
            self.model.to(self.device)
            self.model.eval()  # Set to evaluation mode
        except Exception as e:
            raise RuntimeError(f"Failed to load TrOCR model: {e}")

        load_time = (time.time() - load_start) * 1000
        logger.info(f"TrOCR model loaded in {load_time:.0f}ms (device={self.device})")

        # Store torch reference for inference
        self._torch = torch

    def _estimate_confidence(self, scores) -> float:
        """
        Estimate confidence score from generation scores.

        TrOCR generates text token by token. This method computes
        a confidence score based on the softmax probabilities of
        generated tokens.

        Args:
            scores: Generation scores (logits)

        Returns:
            Confidence score from 0.0 to 1.0
        """
        if scores is None or len(scores) == 0:
            return 0.0

        confidences = []
        for score in scores:
            probs = self._torch.softmax(score, dim=-1)
            max_prob = probs.max().item()
            confidences.append(max_prob)

        return sum(confidences) / len(confidences)

    def process(self, image: np.ndarray, language: str) -> Dict[str, Any]:
        """
        Process image with TrOCR.

        Args:
            image: Dispatcher-validated RGB uint8 array with shape (H, W, 3)
            language: Canonical manifest-backed language code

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
            pil_image = Image.fromarray(image)

            logger.debug(f"Processing image: size={pil_image.size}, mode={pil_image.mode}")

            # Prepare input for model
            pixel_values = self.processor(
                images=pil_image,
                return_tensors="pt"
            ).pixel_values.to(self.device)

            # Generate text with scores for confidence estimation
            with self._torch.no_grad():
                outputs = self.model.generate(
                    pixel_values,
                    max_length=128,
                    num_beams=4,
                    return_dict_in_generate=True,
                    output_scores=True
                )

            # Decode generated text
            generated_ids = outputs.sequences
            text = self.processor.batch_decode(
                generated_ids,
                skip_special_tokens=True
            )[0].strip()

            # Estimate confidence
            confidence = self._estimate_confidence(outputs.scores)

            # Calculate processing time
            processing_time_ms = int((time.time() - start_time) * 1000)

            logger.debug(
                f"TrOCR completed: text_length={len(text)}, confidence={confidence:.2%}, "
                f"time={processing_time_ms}ms"
            )

            return {
                "text": text,
                "confidence": confidence,
            }

        except Exception as e:
            processing_time_ms = int((time.time() - start_time) * 1000)
            logger.error(f"TrOCR processing failed: {e}", exc_info=True)

            raise RuntimeError(
                f"TrOCR failed after {processing_time_ms}ms: {e}"
            ) from e
