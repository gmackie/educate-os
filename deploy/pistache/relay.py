"""Inference-only adapter between School OS and the private Pistache gateway."""
import json
import os
from secrets import compare_digest

import httpx
from fastapi import FastAPI, HTTPException, Request
from starlette.responses import StreamingResponse

app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
school_key = "Bearer " + os.environ["SCHOOLOS_PISTACHE_KEY"]
owner_key = "Bearer " + os.environ["PISTACHE_API_TOKEN"]


@app.post("/v1/responses")
async def responses(request: Request):
    authorization = request.headers.get("authorization", "").encode()
    if not compare_digest(authorization, school_key.encode()):
        raise HTTPException(401)
    try:
        body = await request.json()
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise HTTPException(400, "Expected a JSON request") from None
    if not isinstance(body, dict) or body.get("model") != "pistache-auto":
        raise HTTPException(400, "Expected model pistache-auto")
    client = httpx.AsyncClient(timeout=httpx.Timeout(190, connect=5), trust_env=False)
    try:
        upstream = await client.send(client.build_request(
            "POST", "http://127.0.0.1:8790/v1/responses", json=body,
            headers={"Authorization": owner_key},
        ), stream=True)
    except httpx.HTTPError:
        await client.aclose()
        raise HTTPException(502, "Pistache is unavailable") from None

    async def stream():
        try:
            async for chunk in upstream.aiter_bytes():
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(stream(), status_code=upstream.status_code,
                             media_type=upstream.headers.get("content-type"))
