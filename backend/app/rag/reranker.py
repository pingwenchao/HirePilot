import logging
import re
from typing import Any

import httpx

from app.config import get_settings

logger = logging.getLogger("hirepilot.rag.reranker")

WORD_RE = re.compile(r"[A-Za-z0-9_+#.]+|[\u4e00-\u9fff]+")


def _tokenize_for_local_rerank(text: str) -> set[str]:
    tokens: set[str] = set()
    for tok in WORD_RE.findall(text.lower()):
        if tok.isascii():
            if len(tok) >= 2:
                tokens.add(tok)
        elif len(tok) == 1:
            tokens.add(tok)
        else:
            for idx in range(len(tok) - 1):
                tokens.add(tok[idx : idx + 2])
    return tokens


def _local_cross_score(query: str, document: str, base_rrf: float) -> float:
    """Fast lexical-overlap (ASCII + CJK bigrams) + RRF fallback scorer."""
    q_tokens = _tokenize_for_local_rerank(query)
    d_tokens = _tokenize_for_local_rerank(document)
    if not q_tokens or not d_tokens:
        return base_rrf
    overlap = len(q_tokens & d_tokens) / len(q_tokens)
    return round(0.65 * overlap + 0.35 * min(1.0, base_rrf * 30.0), 6)


class RerankClient:
    """SiliconFlow BAAI/bge-reranker-v2-m3 reranker with graceful local fallback."""

    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        model: str | None = None,
        enabled: bool | None = None,
        mock_mode: bool | None = None,
    ) -> None:
        settings = get_settings()
        self.base_url = base_url or settings.rerank_base_url
        self.api_key = api_key if api_key is not None else settings.rerank_api_key
        self.model = model or settings.rerank_model
        self.enabled = settings.rerank_enabled if enabled is None else enabled
        self.mock_mode = settings.llm_mock_mode if mock_mode is None else mock_mode

    def _should_use_local(self) -> bool:
        return (
            not self.enabled
            or self.mock_mode
            or not self.api_key
            or self.api_key.startswith("your_")
        )

    async def rerank(
        self,
        query: str,
        candidates: list[dict[str, Any]],
        top_n: int = 3,
    ) -> list[dict[str, Any]]:
        if not candidates:
            return []

        if self._should_use_local():
            return self._local_rerank(query, candidates, top_n)

        try:
            headers = {
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
            }
            payload = {
                "model": self.model,
                "query": query,
                "documents": [c["content"] for c in candidates],
                "top_n": min(top_n, len(candidates)),
                "return_documents": False,
            }
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.post(self.base_url, headers=headers, json=payload)
                resp.raise_for_status()
                body = resp.json()
                results = body.get("results", []) if isinstance(body, dict) else []

            if not isinstance(results, list):
                return self._local_rerank(query, candidates, top_n)

            reranked: list[dict[str, Any]] = []
            seen_indices: set[int] = set()
            for item in results:
                if not isinstance(item, dict):
                    continue
                raw_idx = item.get("index")
                if (
                    isinstance(raw_idx, bool)
                    or not isinstance(raw_idx, int)
                    or not (0 <= raw_idx < len(candidates))
                    or raw_idx in seen_indices
                ):
                    continue
                seen_indices.add(raw_idx)
                entry = dict(candidates[raw_idx])
                entry["rerank_score"] = float(item.get("relevance_score", 0.0))
                reranked.append(entry)
            if not reranked:
                return self._local_rerank(query, candidates, top_n)
            reranked.sort(key=lambda x: x["rerank_score"], reverse=True)
            return reranked[:top_n]
        except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError, AttributeError) as exc:
            logger.warning("Remote reranker failed (%s); falling back to local rerank.", exc)
            return self._local_rerank(query, candidates, top_n)

    @staticmethod
    def _local_rerank(
        query: str,
        candidates: list[dict[str, Any]],
        top_n: int,
    ) -> list[dict[str, Any]]:
        scored: list[dict[str, Any]] = []
        for cand in candidates:
            entry = dict(cand)
            entry["rerank_score"] = _local_cross_score(
                query,
                cand["content"],
                float(cand.get("rrf_score", 0.0)),
            )
            scored.append(entry)
        scored.sort(key=lambda x: x["rerank_score"], reverse=True)
        return scored[:top_n]
