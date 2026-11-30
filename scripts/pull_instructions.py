#!/usr/bin/env python3
"""Download editing instructions, or upload a video, for the deployed Frame Review app.

Standard library only. Spielberg runs this on his own machine.

  python3 scripts/pull_instructions.py pull --base-url https://your-app.vercel.app
  python3 scripts/pull_instructions.py pull --base-url https://your-app.vercel.app --out ./instructions
  python3 scripts/pull_instructions.py upload --base-url https://your-app.vercel.app --file ./clip.mp4

Uploads, and only uploads, send the optional editor passcode. Pass --passcode
or set EDITOR_PASSCODE. Reads stay open even when a passcode is configured.
The passcode is the X-Editor-Passcode header. It is not printed.

Each pulled instruction is written as it was stored, including the optional
`notes` string (free-form notes for Spielberg). A notes-only entry has
action `note`. A trim entry has action `trim` and in/out frames in params.
A note entered by voice may include `"source": "voice"`. That field is stored
and written through with the rest of the instruction.

If Luke marked the clip ready, this prints that status and `sent_at`, and
writes `ready/<filename>.json` next to the instructions. Ready is only a
marker. It does not send a message or change the video.

Videos go straight to Vercel Blob with the same client-upload handshake the
browser uses. Files larger than one part (8 MB, or FRAME_REVIEW_PART_SIZE when
that test hook is set) are uploaded in parts. Leave FRAME_REVIEW_PART_SIZE unset:
Blob rejects parts smaller than 5 MB except the last one.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

PASSCODE_HEADER = "X-Editor-Passcode"
DEFAULT_PART_SIZE = 8 * 1024 * 1024
VIDEO_TYPES = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
}


def part_size() -> int:
    raw = os.environ.get("FRAME_REVIEW_PART_SIZE")
    if not raw:
        return DEFAULT_PART_SIZE
    try:
        size = int(raw)
    except ValueError:
        die("FRAME_REVIEW_PART_SIZE must be an integer")
    if size < 1:
        die("FRAME_REVIEW_PART_SIZE must be positive")
    return size


def blob_api_base() -> str:
    return (os.environ.get("VERCEL_BLOB_API_URL") or "https://vercel.com/api/blob").rstrip("/")


def die(message: str, code: int = 1) -> None:
    print(message, file=sys.stderr)
    raise SystemExit(code)


def passcode_from(args: argparse.Namespace) -> str:
    if getattr(args, "passcode", None):
        return args.passcode
    return os.environ.get("EDITOR_PASSCODE") or ""


def join_url(base: str, path: str) -> str:
    return base.rstrip("/") + "/" + path.lstrip("/")


def request(method: str, url: str, data: bytes | None = None, headers: dict | None = None, timeout: int = 120):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()


def request_json(method: str, url: str, payload: dict | None = None, headers: dict | None = None, timeout: int = 120):
    body = None if payload is None else json.dumps(payload).encode("utf-8")
    merged = {"content-type": "application/json", **(headers or {})}
    status, raw = request(method, url, body, merged, timeout)
    if not raw:
        return status, None
    try:
        return status, json.loads(raw.decode("utf-8"))
    except json.JSONDecodeError:
        return status, None


def auth_headers(code: str, extra: dict | None = None) -> dict:
    headers = dict(extra or {})
    if code:
        headers[PASSCODE_HEADER] = code
    return headers


def explain_failure(status: int, data, fallback: str) -> str:
    if status == 401 or (isinstance(data, dict) and data.get("passcode")):
        return "This deployment requires EDITOR_PASSCODE. Pass --passcode or set EDITOR_PASSCODE."
    if isinstance(data, dict) and data.get("error"):
        return str(data["error"])
    return f"{fallback} (HTTP {status})"


def content_type_for(name: str) -> str:
    ext = os.path.splitext(name)[1].lower()
    if ext not in VIDEO_TYPES:
        die(f"Upload an mp4, mov, m4v, or webm. Got {name!r}.")
    return VIDEO_TYPES[ext]


def store_id_from_client_token(token: str) -> str:
    parts = token.split("_")
    if len(parts) < 5 or parts[0] != "vercel" or parts[1] != "blob" or parts[2] != "client" or not parts[3]:
        die("The upload token from the server was not a Vercel Blob client token.")
    return parts[3]


def blob_headers(token: str, extra: dict | None = None) -> dict:
    headers = {
        "authorization": f"Bearer {token}",
        "x-vercel-blob-store-id": store_id_from_client_token(token),
        "x-api-version": "13",
        "x-api-blob-request-attempt": "0",
        "x-vercel-blob-access": "public",
    }
    headers.update(extra or {})
    return headers


def blob_url(pathname: str, kind: str) -> str:
    query = urllib.parse.urlencode({"pathname": pathname})
    base = blob_api_base()
    if kind == "mpu":
        return f"{base}/mpu?{query}"
    return f"{base}/?{query}"


def safe_join(root: str, relative: str) -> str:
    parts = [part for part in relative.split("/") if part and part != "."]
    if any(part == ".." for part in parts):
        die(f"Refusing path {relative!r}")
    target = os.path.abspath(os.path.join(root, *parts))
    root_abs = os.path.abspath(root)
    if target != root_abs and not target.startswith(root_abs + os.sep):
        die(f"Refusing path {relative!r}")
    return target


def pull(base: str, out: str, code: str) -> None:
    status, data = request_json("GET", join_url(base, "/api/videos"), headers=auth_headers(code), timeout=60)
    if status != 200 or not isinstance(data, dict) or not data.get("ok"):
        die(explain_failure(status, data, "Could not list videos"))
    videos = data.get("videos") or []
    os.makedirs(out, exist_ok=True)
    count = 0
    thumbs = 0
    for video in videos:
        name = video.get("name") if isinstance(video, dict) else ""
        if not isinstance(name, str) or not name or os.path.basename(name) != name:
            print(f"Skipping a video with an unsafe name: {name!r}", file=sys.stderr)
            continue
        status, payload = request_json(
            "GET",
            join_url(base, "/api/instructions?video=" + urllib.parse.quote(name)),
            headers=auth_headers(code),
            timeout=60,
        )
        if status != 200 or not isinstance(payload, dict) or not payload.get("ok"):
            die(explain_failure(status, payload, f"Could not read instructions for {name}"))
        instructions = payload.get("instructions") or []
        if not isinstance(instructions, list):
            die(f"Instructions for {name} were not a list")
        dest = safe_join(out, name + ".json")
        with open(dest, "w", encoding="utf-8") as handle:
            json.dump(instructions, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
        count += 1
        notes_here = sum(
            1
            for entry in instructions
            if isinstance(entry, dict) and isinstance(entry.get("notes"), str) and entry.get("notes").strip()
        )
        if notes_here:
            print(f"  {name}: {notes_here} instruction(s) with notes")
        ready_status, ready_payload = request_json(
            "GET",
            join_url(base, "/api/ready?video=" + urllib.parse.quote(name)),
            headers=auth_headers(code),
            timeout=60,
        )
        ready = ready_payload.get("ready") if ready_status == 200 and isinstance(ready_payload, dict) else None
        if isinstance(ready, dict) and ready.get("sent_at"):
            print(
                f"  {name}: ready for Spielberg at {ready.get('sent_at')} "
                f"({ready.get('instruction_count')} instructions)"
            )
            ready_dest = safe_join(out, "ready/" + name + ".json")
            os.makedirs(os.path.dirname(ready_dest), exist_ok=True)
            with open(ready_dest, "w", encoding="utf-8") as handle:
                json.dump(ready, handle, indent=2, ensure_ascii=False)
                handle.write("\n")
        else:
            print(f"  {name}: not marked ready")
        for entry in instructions:
            if not isinstance(entry, dict):
                continue
            thumb = entry.get("thumbnail_path")
            if not isinstance(thumb, str) or not thumb.startswith("thumbs/") or not thumb.endswith(".png"):
                continue
            status, raw = request(
                "GET",
                join_url(base, "/api/file?path=" + urllib.parse.quote(thumb)),
                timeout=60,
            )
            if status != 200:
                print(f"Thumbnail {thumb} returned HTTP {status}", file=sys.stderr)
                continue
            target = safe_join(out, thumb)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with open(target, "wb") as handle:
                handle.write(raw)
            thumbs += 1
    print(f"Wrote {count} instruction file(s) and {thumbs} thumbnail(s) to {os.path.abspath(out)}")


def upload_local(base: str, upload_url: str, pathname: str, token: str, file_path: str, content_type: str, code: str) -> dict:
    url = urllib.parse.urljoin(base if base.endswith("/") else base + "/", upload_url.lstrip("/"))
    parsed = urllib.parse.urlsplit(url)
    query = dict(urllib.parse.parse_qsl(parsed.query, keep_blank_values=True))
    query["pathname"] = pathname
    url = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urllib.parse.urlencode(query), ""))
    with open(file_path, "rb") as handle:
        data = handle.read()
    status, raw = request(
        "PUT",
        url,
        data,
        auth_headers(code, {"content-type": content_type, "authorization": f"Bearer {token}"}),
        timeout=300,
    )
    try:
        body = json.loads(raw.decode("utf-8")) if raw else None
    except json.JSONDecodeError:
        body = None
    if status != 200 or not isinstance(body, dict) or not body.get("ok"):
        die(explain_failure(status, body, "Local upload failed"))
    return body


def upload_blob(token: str, pathname: str, file_path: str, content_type: str) -> dict:
    size = os.path.getsize(file_path)
    chunk = part_size()
    if size <= chunk:
        with open(file_path, "rb") as handle:
            data = handle.read()
        status, raw = request(
            "PUT",
            blob_url(pathname, "put"),
            data,
            blob_headers(token, {"x-content-type": content_type}),
            timeout=300,
        )
        return parse_blob_result(status, raw, "Upload")
    created_status, created_raw = request(
        "POST",
        blob_url(pathname, "mpu"),
        None,
        blob_headers(token, {"x-mpu-action": "create", "x-content-type": content_type}),
        timeout=60,
    )
    created = parse_blob_result(created_status, created_raw, "Multipart create")
    key = created.get("key")
    upload_id = created.get("uploadId")
    if not key or not upload_id:
        die("Blob multipart create did not return key and uploadId")
    parts = []
    part_number = 1
    with open(file_path, "rb") as handle:
        while True:
            data = handle.read(chunk)
            if not data:
                break
            status, raw = request(
                "POST",
                blob_url(pathname, "mpu"),
                data,
                blob_headers(
                    token,
                    {
                        "x-mpu-action": "upload",
                        "x-mpu-key": urllib.parse.quote(key, safe=""),
                        "x-mpu-upload-id": upload_id,
                        "x-mpu-part-number": str(part_number),
                        "x-content-type": content_type,
                    },
                ),
                timeout=300,
            )
            uploaded = parse_blob_result(status, raw, f"Part {part_number}")
            etag = uploaded.get("etag")
            if not etag:
                die(f"Blob part {part_number} did not return an etag")
            parts.append({"partNumber": part_number, "etag": etag})
            part_number += 1
    status, raw = request(
        "POST",
        blob_url(pathname, "mpu"),
        json.dumps(parts).encode("utf-8"),
        blob_headers(
            token,
            {
                "content-type": "application/json",
                "x-mpu-action": "complete",
                "x-mpu-key": urllib.parse.quote(key, safe=""),
                "x-mpu-upload-id": upload_id,
                "x-content-type": content_type,
            },
        ),
        timeout=120,
    )
    return parse_blob_result(status, raw, "Multipart complete")


def parse_blob_result(status: int, raw: bytes, label: str) -> dict:
    try:
        data = json.loads(raw.decode("utf-8")) if raw else None
    except json.JSONDecodeError:
        data = None
    if status < 200 or status >= 300 or not isinstance(data, dict):
        message = raw.decode("utf-8", errors="replace")[:500] if raw else ""
        if isinstance(data, dict):
            err = data.get("error")
            if isinstance(err, dict) and err.get("message"):
                message = err["message"]
            elif isinstance(err, str):
                message = err
        die(f"{label} failed (HTTP {status}) {message}".rstrip())
    return data


def upload(base: str, file_path: str, code: str) -> None:
    if not os.path.isfile(file_path):
        die(f"File not found: {file_path}")
    filename = os.path.basename(file_path)
    content_type = content_type_for(filename)
    size = os.path.getsize(file_path)
    if size <= 0:
        die("The video file is empty")
    pathname = f"videos/{filename}"
    multipart = size > part_size()
    status, token_body = request_json(
        "POST",
        join_url(base, "/api/upload"),
        {
            "type": "blob.generate-client-token",
            "payload": {"pathname": pathname, "clientPayload": None, "multipart": multipart},
        },
        auth_headers(code),
        timeout=60,
    )
    if status != 200 or not isinstance(token_body, dict) or not token_body.get("clientToken"):
        die(explain_failure(status, token_body, "Could not start the upload"))
    if token_body.get("mode") == "local":
        result = upload_local(base, token_body.get("uploadUrl") or "/api/local-put", pathname, token_body["clientToken"], file_path, content_type, code)
        print(f"Uploaded {filename} to {result.get('pathname') or pathname}")
        return
    result = upload_blob(token_body["clientToken"], pathname, file_path, content_type)
    print(f"Uploaded {filename} to {result.get('pathname') or pathname}")
    if result.get("url"):
        print(result["url"])


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Pull Frame Review instructions or upload a video.")
    sub = parser.add_subparsers(dest="command", required=True)

    pull_parser = sub.add_parser("pull", help="Download every video's instructions JSON and thumbnails")
    pull_parser.add_argument("--base-url", required=True, help="Deployed app origin, without a trailing path")
    pull_parser.add_argument("--out", default="instructions", help="Folder to write (default: ./instructions)")
    pull_parser.add_argument("--passcode", help="Optional. Not required for reads. EDITOR_PASSCODE is also read.")

    upload_parser = sub.add_parser("upload", help="Upload one local video with a Blob client upload")
    upload_parser.add_argument("--base-url", required=True, help="Deployed app origin, without a trailing path")
    upload_parser.add_argument("--file", required=True, help="Local .mp4, .mov, .m4v, or .webm")
    upload_parser.add_argument("--passcode", help="Required only when the deployment sets EDITOR_PASSCODE")
    return parser


def main() -> None:
    args = build_parser().parse_args()
    code = passcode_from(args)
    if args.command == "pull":
        pull(args.base_url, args.out, code)
    elif args.command == "upload":
        upload(args.base_url, args.file, code)
    else:
        die(f"Unknown command {args.command}")


if __name__ == "__main__":
    main()
