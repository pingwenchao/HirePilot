import re
from typing import Any
from urllib.parse import urlparse

import httpx
from mcp.server.fastmcp import FastMCP

from app.config import get_settings
from app.mcp_tools.ssrf import (
    ResolverFn,
    SSRFBlockedError,
    safe_github_get_json,
    validate_github_url_async,
)

GITHUB_USERNAME_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$")
GITHUB_REPO_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")

mcp = FastMCP("HirePilotGitHubVerifier")


def _auth_headers() -> dict[str, str]:
    token = get_settings().github_token.strip()
    if token:
        return {"Authorization": f"Bearer {token}"}
    return {}


async def inspect_github_profile_impl(
    username: str,
    *,
    resolver: ResolverFn | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    clean_user = username.strip()
    if not GITHUB_USERNAME_RE.match(clean_user):
        raise SSRFBlockedError(f"Invalid GitHub username format: '{username}'.")

    headers = _auth_headers()
    profile_url = f"https://api.github.com/users/{clean_user}"
    repos_url = f"https://api.github.com/users/{clean_user}/repos?per_page=30&sort=updated"

    profile = await safe_github_get_json(
        profile_url,
        headers=headers,
        resolver=resolver,
        transport=transport,
    )
    repos = await safe_github_get_json(
        repos_url,
        headers=headers,
        resolver=resolver,
        transport=transport,
    )
    repo_list = repos if isinstance(repos, list) else []
    original_repos = [r for r in repo_list if not r.get("fork", False)]
    forked_repos = [r for r in repo_list if r.get("fork", False)]

    languages: dict[str, int] = {}
    for repo in original_repos:
        lang = repo.get("language")
        if lang:
            languages[lang] = languages.get(lang, 0) + 1
    top_languages = [
        lang for lang, _ in sorted(languages.items(), key=lambda kv: kv[1], reverse=True)[:5]
    ]

    total_checked = len(repo_list)
    originality_ratio = round(len(original_repos) / total_checked, 2) if total_checked else 0.0
    total_stars = sum(int(r.get("stargazers_count", 0)) for r in original_repos)

    return {
        "verified": True,
        "username": clean_user,
        "public_repos": int(profile.get("public_repos", total_checked)),
        "followers": int(profile.get("followers", 0)),
        "checked_repos": total_checked,
        "original_repos": len(original_repos),
        "forked_repos": len(forked_repos),
        "originality_ratio": originality_ratio,
        "total_original_stars": total_stars,
        "primary_languages": top_languages,
        "last_active_at": profile.get("updated_at"),
    }


async def inspect_github_repo_impl(
    repo_url: str,
    *,
    resolver: ResolverFn | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    # Validate caller-provided URL first (blocks non-github hosts, private IPs, HTTP, etc.)
    await validate_github_url_async(repo_url, resolver=resolver)

    parsed = urlparse(repo_url.strip())
    parts = [p for p in parsed.path.strip("/").split("/") if p]
    if len(parts) < 2:
        raise SSRFBlockedError(f"Expected 'https://github.com/<owner>/<repo>', got: '{repo_url}'.")

    owner, repo = parts[0], parts[1].removesuffix(".git")
    if (
        owner in {".", ".."}
        or repo in {".", ".."}
        or not GITHUB_USERNAME_RE.match(owner)
        or not GITHUB_REPO_SEGMENT_RE.match(repo)
    ):
        raise SSRFBlockedError(f"Invalid GitHub owner/repo segments in URL: '{repo_url}'.")

    api_url = f"https://api.github.com/repos/{owner}/{repo}"
    data = await safe_github_get_json(
        api_url,
        headers=_auth_headers(),
        resolver=resolver,
        transport=transport,
    )
    return {
        "verified": True,
        "full_name": data.get("full_name", f"{owner}/{repo}"),
        "is_fork": bool(data.get("fork", False)),
        "stars": int(data.get("stargazers_count", 0)),
        "forks": int(data.get("forks_count", 0)),
        "language": data.get("language"),
        "size_kb": int(data.get("size", 0)),
        "pushed_at": data.get("pushed_at"),
        "description": data.get("description") or "",
    }


@mcp.tool()
async def inspect_github_profile(username: str) -> dict[str, Any]:
    """Inspect a GitHub user's public activity, originality ratio, and primary languages."""
    return await inspect_github_profile_impl(username)


@mcp.tool()
async def inspect_github_repo(repo_url: str) -> dict[str, Any]:
    """Inspect a specific GitHub repository for ownership (non-fork), stars, and recent commits."""
    return await inspect_github_repo_impl(repo_url)


if __name__ == "__main__":
    mcp.run()
