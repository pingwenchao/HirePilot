import logging
import re
from datetime import UTC, datetime, timedelta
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
logger = logging.getLogger("hirepilot.mcp.github")
TEST_MARKERS = frozenset({"test", "tests", "__tests__", "pytest.ini", "vitest.config.ts", "vitest.config.js"})
CI_MARKERS = frozenset({".github", ".gitlab-ci.yml", ".circleci", "azure-pipelines.yml"})
DOCKER_MARKERS = frozenset({"dockerfile", "docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"})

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
    expected_author: str | None = None,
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

    headers = _auth_headers()
    api_url = f"https://api.github.com/repos/{owner}/{repo}"
    data = await safe_github_get_json(
        api_url,
        headers=headers,
        resolver=resolver,
        transport=transport,
    )
    is_fork = bool(data.get("fork", False))
    stars = int(data.get("stargazers_count", 0))

    # Fault-tolerant commit authorship sampling (never breaks screening on rate limits)
    target_names = {owner.lower()}
    if expected_author and expected_author.strip():
        target_names.add(expected_author.strip().lower())

    total_commits_sampled = 0
    owner_commit_count = 0
    recent_6m_commits = 0
    commit_dates: set[str] = set()
    cutoff_6m = datetime.now(UTC) - timedelta(days=180)
    try:
        commits_raw = await safe_github_get_json(
            f"{api_url}/commits?per_page=20",
            headers=headers,
            resolver=resolver,
            transport=transport,
        )
        if isinstance(commits_raw, list):
            for entry in commits_raw:
                if not isinstance(entry, dict):
                    continue
                total_commits_sampled += 1
                gh_author = entry.get("author") if isinstance(entry.get("author"), dict) else {}
                commit_meta = entry.get("commit") if isinstance(entry.get("commit"), dict) else {}
                git_author = (
                    commit_meta.get("author")
                    if isinstance(commit_meta.get("author"), dict)
                    else {}
                )
                login = str(gh_author.get("login") or "").strip().lower()
                git_name = str(git_author.get("name") or "").strip().lower()
                if (login and login in target_names) or (git_name and git_name in target_names):
                    owner_commit_count += 1
                raw_date = str(git_author.get("date") or "").strip()
                if raw_date:
                    commit_dates.add(raw_date[:10])
                    try:
                        parsed_dt = datetime.fromisoformat(raw_date)
                        if parsed_dt.tzinfo is None:
                            parsed_dt = parsed_dt.replace(tzinfo=UTC)
                        if parsed_dt >= cutoff_6m:
                            recent_6m_commits += 1
                    except ValueError:
                        pass
    except Exception as exc:  # noqa: BLE001
        logger.debug("Skipping GitHub commit authorship lookup for %s/%s: %s", owner, repo, exc)

    owner_commit_ratio = (
        round(owner_commit_count / total_commits_sampled, 2)
        if total_commits_sampled > 0
        else None
    )
    single_day_dump = (
        (total_commits_sampled >= 5 and len(commit_dates) == 1)
        or (total_commits_sampled == 1 and is_fork)
    )

    # Fault-tolerant engineering hygiene check on root directory entries
    hygiene = {
        "has_tests": False,
        "has_ci": False,
        "has_docker": False,
        "has_readme": False,
    }
    try:
        contents_raw = await safe_github_get_json(
            f"{api_url}/contents",
            headers=headers,
            resolver=resolver,
            transport=transport,
        )
        if isinstance(contents_raw, list):
            names = {
                str(item.get("name") or "").strip().lower()
                for item in contents_raw
                if isinstance(item, dict)
            }
            hygiene["has_tests"] = any(n in TEST_MARKERS or n.startswith("test_") for n in names)
            hygiene["has_ci"] = any(n in CI_MARKERS for n in names)
            hygiene["has_docker"] = any(n in DOCKER_MARKERS for n in names)
            hygiene["has_readme"] = any(n.startswith("readme") for n in names)
    except Exception as exc:  # noqa: BLE001
        logger.debug("Skipping GitHub hygiene contents lookup for %s/%s: %s", owner, repo, exc)

    if (is_fork and owner_commit_count == 0 and total_commits_sampled > 0) or (
        stars >= 50 and total_commits_sampled >= 5 and (owner_commit_ratio or 0.0) < 0.05
    ):
        authorship_risk = "high"
    elif (is_fork and (owner_commit_ratio or 0.0) < 0.25) or single_day_dump:
        authorship_risk = "medium"
    else:
        authorship_risk = "low"

    return {
        "verified": True,
        "full_name": data.get("full_name", f"{owner}/{repo}"),
        "is_fork": is_fork,
        "stars": stars,
        "forks": int(data.get("forks_count", 0)),
        "language": data.get("language"),
        "size_kb": int(data.get("size", 0)),
        "pushed_at": data.get("pushed_at"),
        "description": data.get("description") or "",
        "total_commits_sampled": total_commits_sampled,
        "owner_commit_count": owner_commit_count,
        "owner_commit_ratio": owner_commit_ratio,
        "recent_6m_commits": recent_6m_commits,
        "single_day_dump": single_day_dump,
        "hygiene": hygiene,
        "authorship_risk": authorship_risk,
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
