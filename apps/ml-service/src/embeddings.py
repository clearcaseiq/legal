"""Embedding helpers with a sklearn-free fallback for locked-down Windows hosts."""

from __future__ import annotations

import hashlib
import re
from functools import lru_cache
from typing import Sequence

import numpy as np

from .config import settings

_TOKEN_RE = re.compile(r"[a-z0-9§]+", re.I)


def _hash_embed_one(text: str, dim: int) -> np.ndarray:
    vec = np.zeros(dim, dtype=np.float32)
    tokens = _TOKEN_RE.findall((text or "").lower())
    if not tokens:
        return vec
    for token in tokens:
        digest = hashlib.blake2b(token.encode("utf-8"), digest_size=8).digest()
        idx = int.from_bytes(digest[:4], "little") % dim
        sign = 1.0 if digest[4] % 2 == 0 else -1.0
        vec[idx] += sign
    norm = float(np.linalg.norm(vec))
    if norm > 0:
        vec /= norm
    return vec


def hash_embed(texts: Sequence[str], dim: int | None = None) -> np.ndarray:
    dim = dim or settings.pgvector_embedding_dim
    return np.vstack([_hash_embed_one(text, dim) for text in texts])


@lru_cache(maxsize=1)
def _sentence_transformer():
    from sentence_transformers import SentenceTransformer

    return SentenceTransformer(settings.embedding_model_name)


def encode_texts(texts: Sequence[str]) -> tuple[np.ndarray, str]:
    """Return (embeddings, backend_name). Prefers sentence-transformers when available."""
    try:
        model = _sentence_transformer()
        vectors = model.encode(list(texts), normalize_embeddings=True)
        return np.asarray(vectors, dtype=np.float32), "sentence_transformers"
    except Exception:
        return hash_embed(texts), "hash_fallback"
