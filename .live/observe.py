"""Run the real API, worker and SurrealDB; watch what the episode list returns."""

import json
import subprocess
import time
import urllib.error
import urllib.request

API = "http://127.0.0.1:5055"


def call(method, path, body=None):
    req = urllib.request.Request(
        API + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{method} {path}: {e.code} {e.read().decode()}")


def start(cmd, log):
    return subprocess.Popen(cmd, stdout=open(log, "a"), stderr=subprocess.STDOUT)


def start_worker():
    return start(
        ["surreal-commands-worker", "--import-modules", "commands"], "worker.log"
    )


def status_in_list(name):
    return next(
        (e["job_status"] for e in call("GET", "/api/podcasts/episodes") if e["name"] == name),
        None,
    )


def generate(name):
    t0 = time.monotonic()
    body = {
        "episode_profile": "live",
        "speaker_profile": "live",
        "episode_name": name,
        "content": "Some text.",
    }
    return call("POST", "/api/podcasts/generate", body)["job_id"], t0


def watch(name, job, t0, seen, until, timeout):
    """Alternate list and job reads; keep each new (episode, job) pair."""
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        episode = status_in_list(name)
        status = call("GET", f"/api/podcasts/jobs/{job}")["status"]
        pair = (episode, status)
        if not seen or seen[-1][1:] != pair:
            seen.append((round(time.monotonic() - t0, 3), *pair))
        if until(episode, status):
            return True
    return False


def done(episode, status):
    return status in ("completed", "failed")


api = start(["python", "run_api.py"], "api.log")
for _ in range(120):
    try:
        urllib.request.urlopen(API + "/health", timeout=2)
        break
    except OSError:
        time.sleep(1)
else:
    raise SystemExit("API did not start")

llm = call("POST", "/api/models", {"name": "m", "provider": "ollama", "type": "language"})["id"]
tts = call("POST", "/api/models", {"name": "t", "provider": "openai", "type": "text_to_speech"})["id"]
speaker = {"name": "A", "voice_id": "v", "backstory": "b", "personality": "p"}
call("POST", "/api/speaker-profiles", {"name": "live", "voice_model": tts, "speakers": [speaker]})
call(
    "POST",
    "/api/episode-profiles",
    {
        "name": "live",
        "speaker_config": "live",
        "outline_llm": llm,
        "transcript_llm": llm,
        "default_briefing": "b",
        "num_segments": 3,
    },
)

worker = start_worker()
time.sleep(20)
rounds, missed, listed_new = 10, 0, 0
print("IDLE WORKER: (seconds since POST, episode job_status in the list, job status)")
for i in range(rounds):
    name = f"idle-{i}"
    job, t0 = generate(name)
    first = status_in_list(name)  # the refetch the browser does after Generate
    missed += first is None
    seen = []
    finished = watch(name, job, t0, seen, done, 60)
    listed_new += first == "new" or any(s[1] == "new" for s in seen)
    print(f"  {name}: first list read={first}; {seen}; finished={finished}", flush=True)
print(f"RESULT idle: the first list read had no episode in {missed}/{rounds} rounds")

worker.terminate()
worker.wait(30)
job, t0 = generate("queued")
seen = []
watch("queued", job, t0, seen, lambda e, s: False, 20)
print(f"WORKER STOPPED for 20 s: {seen}", flush=True)
worker = start_worker()
watch("queued", job, t0, seen, done, 120)
listed_new += any(s[1] == "new" for s in seen)
print(f"WORKER STARTED: {seen}")
print(f"RESULT: rounds where the list returned an episode with job_status new: {listed_new}")
worker.terminate()
api.terminate()
