"""Throwaway probe: inputs the send tests do not cover."""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel, field_validator

from open_notebook.exceptions import invalid_input

SPEAKER = {"name": "Ava", "voice_id": "v", "backstory": "b", "personality": "p"}
STORED = {
    "id": "speaker_profile:1",
    "name": "ava",
    "description": None,
    "voice_model": None,
    "speakers": [SPEAKER],
}
BODY = {
    "name": "daily",
    "speaker_config": "speaker_profile:1",
    "default_briefing": "b",
}


@pytest.fixture
def client():
    from api.main import app

    return TestClient(app, raise_server_exceptions=False)


def send(client, method, url, body, speaker_row=STORED):
    async def query(sql, params=None):
        if "WHERE name" in sql and "SELECT id" in sql:
            return []
        if "speaker_profile" in sql or "speaker_profile" in str(params):
            return [speaker_row]
        return [{"id": "episode_profile:1", "name": "daily", "default_briefing": "b"}]

    with (
        patch("api.routers.speaker_profiles.repo_query", side_effect=query),
        patch("api.routers.episode_profiles.repo_query", side_effect=query),
        patch("open_notebook.podcasts.models.repo_query", side_effect=query),
        patch("open_notebook.domain.base.repo_query", side_effect=query),
        patch("open_notebook.domain.base.repo_create", new_callable=AsyncMock) as c,
        patch("open_notebook.domain.base.repo_update", new_callable=AsyncMock) as u,
    ):
        c.return_value = [{"id": "episode_profile:9"}]
        u.return_value = [{"id": "episode_profile:1"}]
        r = client.request(method, url, json=body)
    print("PROBE", method, body, r.status_code, r.text, c.called, u.called)
    return r


@pytest.mark.parametrize("n", [-1, 0, 2, 3, 20, 21, 10**30, True, "7", 7.0, 7.5, None])
@pytest.mark.parametrize("method", ["POST", "PUT"])
def test_segments(client, method, n):
    url = "/api/episode-profiles" + ("/episode_profile:1" if method == "PUT" else "")
    r = send(client, method, url, {**BODY, "num_segments": n})
    assert r.status_code != 500
    assert r.status_code == 422 or "Value error" not in str(r.json())


@pytest.mark.parametrize(
    "speakers",
    [
        [{}],
        [SPEAKER, {"name": "B"}],
        [{**SPEAKER, "backstory": None}],
        [{**SPEAKER, "name": "Value error, x"}],
    ],
)
@pytest.mark.parametrize("method", ["POST", "PUT"])
def test_speakers(client, method, speakers):
    url = "/api/speaker-profiles" + ("/speaker_profile:1" if method == "PUT" else "")
    r = send(client, method, url, {"name": "ava", "speakers": speakers})
    assert r.status_code in (200, 400)


@pytest.mark.parametrize("method", ["POST", "PUT"])
def test_stored_speaker_is_invalid(client, method):
    url = "/api/episode-profiles" + ("/episode_profile:1" if method == "PUT" else "")
    r = send(client, method, url, BODY, {**STORED, "speakers": []})
    assert r.status_code == 400


def test_stored_target_is_invalid(client):
    body = {"name": "ava", "speakers": [SPEAKER]}
    url = "/api/speaker-profiles/speaker_profile:1"
    r = send(client, "PUT", url, body, {**STORED, "speakers": []})
    assert r.status_code == 500


def test_joined_messages():
    class M(BaseModel):
        a: int
        b: int

        @field_validator("b")
        @classmethod
        def check(cls, v):
            raise ValueError("Value error, kept once")

    with pytest.raises(ValueError) as e:
        M(a="x", b=1)
    text = str(invalid_input(e.value, "thing"))
    print("PROBE", text)
    assert text.endswith("; Value error, kept once")
