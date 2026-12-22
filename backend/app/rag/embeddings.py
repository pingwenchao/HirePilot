import asyncio
import hashlib
import logging
import math
import re

import httpx

from app.config import get_settings

logger = logging.getLogger("hirepilot.rag.embeddings")

TOKEN_RE = re.compile(r"[A-Za-z0-9_+#.]+|[\u4e00-\u9fff]{1,2}")
RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
MAX_EMBED_BATCH_SIZE = 32
MAX_EMBED_INPUT_CHARS = 8000


class EmbeddingServiceError(RuntimeError):
    """Raised when the remote embedding API fails in live mode."""


def deterministic_local_embedding(text: str, dim: int = 1024) -> list[float]:
    """Deterministic L2-normalized feature-hashed embedding for offline tests & mock mode."""
    vec = [0.0] * dim
    tokens = [t.lower() for t in TOKEN_RE.findall(text)]
    if not tokens:
        vec[0] = 1.0
        return vec

    # Include unigrams and bigrams so semantic overlap yields high cosine similarity
    features = list(tokens)
    features.extend(f"{tokens[i]}_{tokens[i + 1]}" for i in range(len(tokens) - 1))

    for feat in features:
        digest = hashlib.blake2b(feat.encode("utf-8"), digest_size=8).digest()
        idx = int.from_bytes(digest[:4], "big") % dim
        sign = 1.0 if (digest[4] & 1) == 0 else -1.0
        vec[idx] += sign

    norm = math.sqrt(sum(v * v for v in vec))
    if norm == 0.0:
        vec[0] = 1.0
        return vec
    return [v / norm for v in vec]


class EmbeddingClient:
    """OpenAI-compatible async embedding client (SiliconFlow BAAI/bge-m3 1024-dim default)."""

    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        model: str | None = None,
        dim: int | None = None,
        mock_mode: bool | None = None,
    ) -> None:
        settings = get_settings()
        self.base_url = (base_url or settings.embedding_base_url).rstrip("/")
        self.api_key = api_key if api_key is not None else settings.embedding_api_key
        self.model = model or settings.embedding_model
        self.dim = dim or settings.embedding_dim
        self.mock_mode = settings.llm_mock_mode if mock_mode is None else mock_mode

    def _should_use_local(self) -> bool:
        return self.mock_mode or not self.api_key or self.api_key.startswith("your_")

    async def embed_texts(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        if self._should_use_local():
            return [deterministic_local_embedding(t, self.dim) for t in texts]

        url = f"{self.base_url}/embeddings"
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        max_attempts = 3
        vectors: list[list[float]] = []

        async with httpx.AsyncClient(timeout=15.0) as client:
            for start in range(0, len(texts), MAX_EMBED_BATCH_SIZE):
                chunk = [t[:MAX_EMBED_INPUT_CHARS] for t in texts[start : start + MAX_EMBED_BATCH_SIZE]]
                payload: dict[str, object] = {
                    "model": self.model,
                    "input": chunk,
                }
                data: dict[str, object] | None = None
                last_exc: Exception | None = None

                for attempt in range(max_attempts):
                    try:
                        resp = await client.post(url, headers=headers, json=payload)
                        resp.raise_for_status()
                        data = resp.json()
                        break
                    except (httpx.HTTPStatusError, httpx.TransportError, TimeoutError, ValueError) as exc:
                        last_exc = exc
                        is_retryable_status = (
                            isinstance(exc, httpx.HTTPStatusError)
                            and exc.response.status_code in RETRYABLE_STATUS_CODES
                        )
                        is_transport = isinstance(exc, (httpx.TransportError, TimeoutError))
                        if attempt < max_attempts - 1 and (is_retryable_status or is_transport):
                            await asyncio.sleep(0.5 * (2**attempt))
                            continue
                        break

                if (
                    not isinstance(data, dict)
                    or not isinstance(data.get("data"), list)
                    or len(data["data"]) != len(chunk)
                ):
                    logger.error(
                        "Embedding API call failed after %d attempt(s) in live mode: %s",
                        max_attempts,
                        last_exc,
                    )
                    raise EmbeddingServiceError(
                        f"Remote embedding service unavailable after {max_attempts} attempt(s): {last_exc}"
                    ) from last_exc

                ordered = sorted(data["data"], key=lambda item: item["index"])
                for item in ordered:
                    emb = [float(x) for x in item["embedding"]]
                    if len(emb) != self.dim:
                        # Truncate or zero-pad only if provider returns MRL/non-default dimension,
                        # then re-normalize to unit L2 length for cosine similarity correctness.
                        emb = (emb + [0.0] * self.dim)[: self.dim]
                        norm = math.sqrt(sum(v * v for v in emb))
                        if norm > 0.0:
                            emb = [v / norm for v in emb]
                    vectors.append(emb)
        return vectors

    async def embed_text(self, text: str) -> list[float]:
        return (await self.embed_texts([text]))[0]
