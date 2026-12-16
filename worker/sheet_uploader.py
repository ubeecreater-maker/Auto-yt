#!/usr/bin/env python3
"""
KathaFlow Studio — Autonomous Google Sheet -> YouTube Uploader, Scheduler & Self-Check Worker

Workflow:
1. Your nightly Gemini Scheduled Task generates videos/thumbnails and fills rows in your Google Sheet
   with Status = "Ready".
2. This worker runs daily via GitHub Actions (07:37 AM IST + 08:12 AM IST backup) or on-demand from GitHub Actions / Dashboard.
3. Every run starts with a Full System Self-Check (Service Account JSON, Google Sheet read/tab access,
   column mapping, YouTube Project 1 OAuth, YouTube Project 2 OAuth) and writes a clean summary table
   directly into GitHub Actions Job Summary ($GITHUB_STEP_SUMMARY) so you can inspect everything on phone.
4. For every row with Status == "Ready" (when not in check-only/dry-run mode):
   - Downloads the video (.mp4) and optional custom thumbnail (.png/.jpg) from a direct HTTPS link
     or Google Drive share link.
   - Routes uploads across Dual Google Cloud YouTube Projects to stay under 10,000 quota units/project:
       * Project 1 (YOUTUBE_CLIENT_1_*): first 6 videos per day
       * Project 2 (YOUTUBE_CLIENT_2_*): remaining videos (7-11+)
   - Uploads & schedules on YouTube (privacyStatus='private', publishAt=ISO-8601 +05:30 IST,
     containsSyntheticMedia=True) and applies custom thumbnail via thumbnails.set() when available.
   - Writes back Status='Scheduled', real YouTube Video ID, and Notes directly into the Google Sheet!
"""
import argparse
import json
import os
import re
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

import requests
from dotenv import load_dotenv
from google.auth.transport.requests import Request
from google.oauth2 import service_account
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import MediaFileUpload

load_dotenv()

DEFAULT_SPREADSHEET_ID = "1vcyFPKdVlmTrFmZS693RogyPLUGptKCuxkPkIVCOrBE"
SHEETS_SCOPES = ["https://www.googleapis.com/auth/spreadsheets"]
IST_TZ = timezone(timedelta(hours=5, minutes=30))

DRIVE_PATTERNS = [
    re.compile(r"drive\.google\.com/file/d/([a-zA-Z0-9_-]{10,})", re.I),
    re.compile(r"drive\.google\.com/open\?id=([a-zA-Z0-9_-]{10,})", re.I),
    re.compile(r"drive\.google\.com/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]{10,})", re.I),
]


def col_index_to_letter(idx: int) -> str:
    """Converts 0-based column index to A1 column letters (0 -> A, 9 -> J, 26 -> AA)."""
    letters = []
    n = idx + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        letters.append(chr(65 + rem))
    return "".join(reversed(letters))


def find_header_col(headers: list[str], aliases: list[str], fallback: int) -> int:
    normalized = [str(h or "").strip().lower() for h in headers]
    for alias in aliases:
        for i, h in enumerate(normalized):
            if h == alias or alias in h:
                return i
    return fallback


def detect_column_map(header_row: list[str]) -> dict[str, int]:
    return {
        "row_id": find_header_col(header_row, ["row id", "id"], 0),
        "date_ist": find_header_col(header_row, ["date (ist)", "date"], 1),
        "format": find_header_col(header_row, ["format", "type", "aspect"], 2),
        "title": find_header_col(header_row, ["title"], 3),
        "description": find_header_col(header_row, ["description", "desc"], 4),
        "tags": find_header_col(header_row, ["tags", "keywords"], 5),
        "video_url": find_header_col(header_row, ["video url", "video link", "video"], 6),
        "thumb_url": find_header_col(header_row, ["thumbnail url", "thumbnail link", "thumbnail"], 7),
        "sched_time": find_header_col(header_row, ["scheduled time", "schedule", "time"], 8),
        "status": find_header_col(header_row, ["status"], 9),
        "yt_id": find_header_col(header_row, ["youtube video id", "video id", "yt id"], 10),
        "notes": find_header_col(header_row, ["notes", "error"], 11),
    }


def extract_drive_file_id(url: str) -> str | None:
    for pattern in DRIVE_PATTERNS:
        m = pattern.search(url.strip())
        if m:
            return m.group(1)
    return None


def download_asset(url: str, dest_path: Path) -> Path:
    """Downloads a video or thumbnail from either a direct HTTPS URL or a Google Drive share link."""
    clean_url = url.strip()
    parsed = urlparse(clean_url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError(f"Unsupported URL scheme for asset download: {clean_url}")

    session = requests.Session()
    drive_id = extract_drive_file_id(clean_url)

    if drive_id:
        download_url = f"https://drive.usercontent.google.com/download?id={drive_id}&export=download&confirm=t"
        resp = session.get(download_url, stream=True, timeout=180)
        if resp.status_code != 200 or "text/html" in resp.headers.get("Content-Type", ""):
            fallback_url = f"https://drive.google.com/uc?export=download&id={drive_id}&confirm=t"
            resp = session.get(fallback_url, stream=True, timeout=180)
    else:
        resp = session.get(clean_url, stream=True, timeout=180)

    resp.raise_for_status()
    if "text/html" in resp.headers.get("Content-Type", "").lower():
        raise RuntimeError(
            "Received an HTML page instead of a media file. Make sure Google Drive sharing is set to 'Anyone with the link can view'."
        )

    with dest_path.open("wb") as fh:
        for chunk in resp.iter_content(chunk_size=1024 * 1024):
            if chunk:
                fh.write(chunk)

    if dest_path.stat().st_size == 0:
        raise RuntimeError(f"Downloaded file is empty: {clean_url}")
    return dest_path


def parse_service_account_info() -> dict:
    sa_raw = os.getenv("GOOGLE_SERVICE_ACCOUNT_JSON", "").strip()
    if not sa_raw:
        raise RuntimeError(
            "Secret GOOGLE_SERVICE_ACCOUNT_JSON is empty. Paste the full downloaded .json key into GitHub Secrets."
        )
    try:
        info = json.loads(sa_raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError(
            f"GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON ({exc}). Make sure you copied everything from '{{' to '}}'."
        ) from exc

    if not isinstance(info, dict) or not info.get("client_email") or not info.get("private_key"):
        raise RuntimeError(
            "GOOGLE_SERVICE_ACCOUNT_JSON is missing 'client_email' or 'private_key'. Download a JSON key from IAM -> Service Accounts -> Keys."
        )
    return info


def build_sheets_service(sa_info: dict):
    creds = service_account.Credentials.from_service_account_info(
        sa_info, scopes=SHEETS_SCOPES
    )
    return build("sheets", "v4", credentials=creds)


def build_youtube_client(project_num: int):
    prefix = f"YOUTUBE_CLIENT_{project_num}"
    client_id = os.getenv(f"{prefix}_ID", "").strip()
    client_secret = os.getenv(f"{prefix}_SECRET", "").strip()
    refresh_token = os.getenv(f"{prefix}_REFRESH_TOKEN", "").strip()

    missing = [
        name
        for name, val in [
            (f"{prefix}_ID", client_id),
            (f"{prefix}_SECRET", client_secret),
            (f"{prefix}_REFRESH_TOKEN", refresh_token),
        ]
        if not val
    ]
    if missing:
        raise RuntimeError(f"Missing GitHub Secret(s): {', '.join(missing)}")

    # Omit scopes on refresh so Google automatically uses all scopes already granted to the refresh token.
    creds = Credentials(
        token=None,
        refresh_token=refresh_token,
        token_uri="https://oauth2.googleapis.com/token",
        client_id=client_id,
        client_secret=client_secret,
    )
    creds.refresh(Request())
    return build("youtube", "v3", credentials=creds)


def probe_youtube_project(project_num: int) -> tuple[bool, str, object | None]:
    """Tests whether Project N YouTube OAuth secrets refresh cleanly and tries to read channel title."""
    try:
        yt = build_youtube_client(project_num)
    except Exception as exc:
        return False, str(exc), None

    channel_hint = "Token refreshed cleanly (ready to upload)"
    try:
        res = yt.channels().list(part="snippet", mine=True).execute()
        items = res.get("items", [])
        if items:
            title = items[0].get("snippet", {}).get("title", "Connected Channel")
            channel_hint = f"Connected to YouTube channel: **{title}**"
        else:
            channel_hint = "Token valid (no YouTube channel found on this Google account — create a channel on YouTube first)"
    except HttpError as exc:
        # Tokens minted with only youtube.upload scope can still upload even if channels.list returns 403 insufficientPermissions.
        if exc.resp.status == 403 and "insufficient" in str(exc).lower():
            channel_hint = "Token valid with `youtube.upload` scope (ready for video & thumbnail uploads)"
        else:
            channel_hint = f"Token refreshed (channel lookup note: HTTP {exc.resp.status})"
    except Exception:
        pass

    return True, channel_hint, yt


def update_sheet_row_result(
    sheets_service,
    spreadsheet_id: str,
    tab_name: str,
    row_number: int,
    col_map: dict[str, int],
    status: str,
    video_id: str,
    notes: str,
) -> None:
    escaped_tab = tab_name.replace("'", "''")
    status_col = col_index_to_letter(col_map["status"])
    yt_col = col_index_to_letter(col_map["yt_id"])
    notes_col = col_index_to_letter(col_map["notes"])
    data = [
        {"range": f"'{escaped_tab}'!{status_col}{row_number}", "values": [[status]]},
        {"range": f"'{escaped_tab}'!{yt_col}{row_number}", "values": [[video_id]]},
        {"range": f"'{escaped_tab}'!{notes_col}{row_number}", "values": [[notes[:400]]]},
    ]
    sheets_service.spreadsheets().values().batchUpdate(
        spreadsheetId=spreadsheet_id,
        body={"valueInputOption": "USER_ENTERED", "data": data},
    ).execute()


def build_publish_iso(
    date_ist: str, time_ist: str, past_shift_index: int = 0
) -> tuple[str, bool]:
    """
    Returns (ISO-8601 +05:30 publishAt string, was_adjusted_to_future).
    YouTube rejects publishAt timestamps in the past, so missed slots from earlier today
    safely stagger into the future (+15m, +30m, +45m...) instead of colliding or failing.
    """
    now_ist = datetime.now(IST_TZ)
    clean_date = (
        date_ist.strip()
        if re.match(r"^\d{4}-\d{2}-\d{2}$", date_ist.strip())
        else now_ist.strftime("%Y-%m-%d")
    )
    clean_time = time_ist.strip() if re.match(r"^\d{2}:\d{2}$", time_ist.strip()) else "09:00"

    try:
        dt = datetime.strptime(f"{clean_date} {clean_time}", "%Y-%m-%d %H:%M").replace(tzinfo=IST_TZ)
    except ValueError:
        dt = now_ist + timedelta(minutes=15 * (past_shift_index + 1))
        return dt.replace(second=0, microsecond=0).isoformat(), True

    if dt <= now_ist + timedelta(minutes=5):
        adjusted = (now_ist + timedelta(minutes=15 * (past_shift_index + 1))).replace(
            second=0, microsecond=0
        )
        return adjusted.isoformat(), True

    return dt.isoformat(), False


def upload_video_to_youtube(
    youtube,
    video_file: Path,
    thumbnail_file: Path | None,
    title: str,
    description: str,
    tags: list[str],
    publish_at_iso: str,
) -> tuple[str, str]:
    body = {
        "snippet": {
            "title": title[:100],
            "description": description[:4950],
            "tags": tags[:25],
            "categoryId": "24",
            "defaultLanguage": "hi",
            "defaultAudioLanguage": "hi",
        },
        "status": {
            "privacyStatus": "private",
            "publishAt": publish_at_iso,
            "selfDeclaredMadeForKids": False,
            "containsSyntheticMedia": True,
        },
    }

    media = MediaFileUpload(
        str(video_file),
        mimetype="video/mp4",
        chunksize=8 * 1024 * 1024,
        resumable=True,
    )

    request = youtube.videos().insert(
        part="snippet,status",
        body=body,
        media_body=media,
    )

    response = None
    while response is None:
        _, response = request.next_chunk()

    video_id = response["id"]
    thumb_note = ""

    if thumbnail_file and thumbnail_file.exists():
        try:
            header_bytes = thumbnail_file.read_bytes()[:12]
            if header_bytes.startswith(b"\xff\xd8\xff"):
                mime = "image/jpeg"
            elif header_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
                mime = "image/png"
            elif header_bytes[:4] == b"RIFF" and header_bytes[8:12] == b"WEBP":
                mime = "image/webp"
            else:
                ext = thumbnail_file.suffix.lower()
                mime = "image/jpeg" if ext in (".jpg", ".jpeg") else "image/png"
            youtube.thumbnails().set(
                videoId=video_id,
                media_body=MediaFileUpload(str(thumbnail_file), mimetype=mime),
            ).execute()
        except Exception as thumb_exc:
            thumb_note = f" (Thumbnail skipped: {str(thumb_exc)[:120]})"

    return video_id, thumb_note


INSTAGRAM_GRAPH_VERSION = "v21.0"


def resolve_public_media_url(url: str) -> str:
    """Converts a Google Drive share link into a direct HTTPS download URL for Meta Graph API."""
    clean_url = url.strip()
    drive_id = extract_drive_file_id(clean_url)
    if drive_id:
        return f"https://drive.usercontent.google.com/download?id={drive_id}&export=download&confirm=t"
    return clean_url


def probe_instagram_account() -> tuple[bool, str, tuple[str, str] | None]:
    """Tests INSTAGRAM_ACCOUNT_ID and INSTAGRAM_ACCESS_TOKEN against Meta Graph API."""
    ig_id = os.getenv("INSTAGRAM_ACCOUNT_ID", "").strip()
    ig_token = os.getenv("INSTAGRAM_ACCESS_TOKEN", "").strip()
    if not ig_id and not ig_token:
        return (
            True,
            "Not configured yet (optional) — add INSTAGRAM_ACCOUNT_ID & INSTAGRAM_ACCESS_TOKEN in GitHub Secrets to auto-post 9:16 Shorts as Reels.",
            None,
        )
    if not ig_id or not ig_token:
        missing = "INSTAGRAM_ACCOUNT_ID" if not ig_id else "INSTAGRAM_ACCESS_TOKEN"
        return False, f"Missing GitHub Secret: {missing}", None

    try:
        resp = requests.get(
            f"https://graph.facebook.com/{INSTAGRAM_GRAPH_VERSION}/{ig_id}",
            params={"fields": "id,username,name", "access_token": ig_token},
            timeout=20,
        )
        data = resp.json()
        if not resp.ok or "error" in data:
            err = data.get("error", {}).get("message", f"HTTP {resp.status_code}")
            return False, f"Instagram Graph API error: {err[:180]}", None
        username = data.get("username") or data.get("name") or ig_id
        return True, f"Connected to Instagram Reels: **@{username}** (`{ig_id}`)", (ig_id, ig_token)
    except Exception as exc:
        return False, f"Instagram check failed: {str(exc)[:180]}", None


def build_instagram_caption(title: str, description: str, tags: list[str]) -> str:
    clean_title = title.replace("#Shorts", "").replace("#shorts", "").strip()
    parts = [clean_title]
    if description.strip():
        parts.append(description.strip())
    if tags:
        hashtags = []
        for t in tags[:12]:
            slug = re.sub(r"[^a-zA-Z0-9_]", "", t.replace(" ", ""))
            if slug:
                hashtags.append(f"#{slug}")
        if hashtags:
            parts.append(" ".join(hashtags))
    return "\n\n".join(p for p in parts if p)[:2180]


def upload_reel_to_instagram(
    ig_account_id: str,
    ig_access_token: str,
    video_url: str,
    title: str,
    description: str,
    tags: list[str],
) -> str:
    """Publishes a vertical 9:16 Short as an Instagram Reel via Meta Graph API v21.0."""
    public_video_url = resolve_public_media_url(video_url)
    caption = build_instagram_caption(title, description, tags)

    create_resp = requests.post(
        f"https://graph.facebook.com/{INSTAGRAM_GRAPH_VERSION}/{ig_account_id}/media",
        data={
            "media_type": "REELS",
            "video_url": public_video_url,
            "caption": caption,
            "share_to_feed": "true",
            "access_token": ig_access_token,
        },
        timeout=60,
    )
    create_data = create_resp.json()
    if not create_resp.ok or not create_data.get("id"):
        err = create_data.get("error", {}).get("message", create_resp.text[:180])
        raise RuntimeError(f"IG container error: {err}")

    creation_id = create_data["id"]

    # Poll until Instagram finishes downloading & encoding the video
    for _ in range(36):
        time.sleep(5)
        status_resp = requests.get(
            f"https://graph.facebook.com/{INSTAGRAM_GRAPH_VERSION}/{creation_id}",
            params={"fields": "status_code,status", "access_token": ig_access_token},
            timeout=30,
        )
        status_data = status_resp.json()
        code = str(status_data.get("status_code", "")).upper()
        if code == "FINISHED":
            break
        if code in ("ERROR", "EXPIRED"):
            raise RuntimeError(
                f"IG processing {code}: {status_data.get('status') or status_data}"
            )
    else:
        raise RuntimeError("IG Reel processing timed out after 180s.")

    pub_resp = requests.post(
        f"https://graph.facebook.com/{INSTAGRAM_GRAPH_VERSION}/{ig_account_id}/media_publish",
        data={
            "creation_id": creation_id,
            "access_token": ig_access_token,
        },
        timeout=60,
    )
    pub_data = pub_resp.json()
    if not pub_resp.ok or not pub_data.get("id"):
        err = pub_data.get("error", {}).get("message", pub_resp.text[:180])
        raise RuntimeError(f"IG publish error: {err}")

    media_id = pub_data["id"]
    try:
        link_resp = requests.get(
            f"https://graph.facebook.com/{INSTAGRAM_GRAPH_VERSION}/{media_id}",
            params={"fields": "permalink", "access_token": ig_access_token},
            timeout=15,
        )
        permalink = link_resp.json().get("permalink")
        if permalink:
            return str(permalink)
    except Exception:
        pass
    return f"IG:{media_id}"


def resolve_sheet_metadata(
    sheets_service, spreadsheet_id: str, preferred_tab: str
) -> tuple[str, str, list[str]]:
    """Fetches spreadsheet title + tab names dynamically so the uploader never crashes on tab mismatches."""
    meta = (
        sheets_service.spreadsheets()
        .get(spreadsheetId=spreadsheet_id, fields="properties.title,sheets.properties.title")
        .execute()
    )
    title = meta.get("properties", {}).get("title", "Untitled Spreadsheet")
    tabs = [
        s.get("properties", {}).get("title", "").strip()
        for s in meta.get("sheets", [])
        if s.get("properties", {}).get("title", "").strip()
    ]
    if not tabs:
        return title, preferred_tab or "VideoQueue", []
    if preferred_tab and preferred_tab in tabs:
        return title, preferred_tab, tabs
    return title, tabs[0], tabs


def write_github_summary(checks: list[tuple[str, bool, str]], extra_lines: list[str]) -> None:
    lines = [
        "## KathaFlow Studio — Full Automation Self-Check & Upload Report",
        "",
        "| Component | Status | Details |",
        "| --- | :---: | --- |",
    ]
    for name, ok, detail in checks:
        icon = "✅ PASS" if ok else "❌ FAIL"
        safe_detail = str(detail).replace("\n", " ").replace("|", "\\|")
        lines.append(f"| **{name}** | {icon} | {safe_detail} |")

    if extra_lines:
        lines.append("")
        lines.extend(extra_lines)

    report = "\n".join(lines) + "\n"
    print("\n" + "=" * 72)
    print(report)
    print("=" * 72 + "\n")

    summary_path = os.getenv("GITHUB_STEP_SUMMARY", "").strip()
    if summary_path:
        try:
            with open(summary_path, "a", encoding="utf-8") as fh:
                fh.write(report)
        except Exception as exc:
            print(f"[sheet_uploader] Could not write GITHUB_STEP_SUMMARY: {exc}")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="KathaFlow Full System Self-Check & Google Sheet -> YouTube Uploader"
    )
    parser.add_argument(
        "--spreadsheet-id",
        default=os.getenv("GOOGLE_SHEET_ID", "").strip() or DEFAULT_SPREADSHEET_ID,
    )
    parser.add_argument("--sheet-tab", default=os.getenv("GOOGLE_SHEET_TAB", "VideoQueue").strip())
    parser.add_argument(
        "--row-index",
        type=int,
        default=int(os.getenv("TARGET_ROW_INDEX", "0").strip() or "0"),
        help="Optional 1-based Google Sheet row number to upload/retry individually.",
    )
    parser.add_argument(
        "--check-only",
        action="store_true",
        default=os.getenv("CHECK_ONLY", "false").lower() == "true",
        help="Run full system diagnostics (Sheets + YouTube Project 1 & 2) without uploading.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        default=os.getenv("SKIP_YOUTUBE_UPLOAD", "false").lower() == "true",
        help="Run full system diagnostics and list Ready rows without uploading to YouTube.",
    )
    args = parser.parse_args()

    is_check_mode = args.check_only or args.dry_run
    checks: list[tuple[str, bool, str]] = []
    extra_lines: list[str] = []
    critical_failure = False

    # 1. Check Service Account JSON
    sa_info: dict | None = None
    sa_email = ""
    try:
        sa_info = parse_service_account_info()
        sa_email = sa_info.get("client_email", "")
        checks.append(("1. Google Service Account JSON", True, f"Valid JSON (`{sa_email}`)"))
    except Exception as exc:
        checks.append(("1. Google Service Account JSON", False, str(exc)))
        critical_failure = True

    # 2. Check Google Sheets API access & read rows
    sheets = None
    active_tab = args.sheet_tab
    values: list[list[str]] = []
    if sa_info:
        try:
            sheets = build_sheets_service(sa_info)
            sheet_title, active_tab, all_tabs = resolve_sheet_metadata(
                sheets, args.spreadsheet_id, args.sheet_tab
            )
            escaped_tab = active_tab.replace("'", "''")
            result = (
                sheets.spreadsheets()
                .values()
                .get(spreadsheetId=args.spreadsheet_id, range=f"'{escaped_tab}'!A1:P500")
                .execute()
            )
            values = result.get("values", [])
            data_row_count = max(0, len(values) - 1)
            checks.append(
                (
                    "2. Google Sheet Connection",
                    True,
                    f"Connected to **{sheet_title}** · Tab `{active_tab}` (tabs: {', '.join(all_tabs) or active_tab}) · {data_row_count} row(s)",
                )
            )
        except HttpError as exc:
            status_code = exc.resp.status
            if status_code == 403 and "sheets.googleapis.com" in str(exc):
                hint = (
                    "Google Sheets API is disabled in your Service Account's Google Cloud project. "
                    "Enable it at https://console.cloud.google.com/apis/library/sheets.googleapis.com"
                )
            elif status_code == 403:
                hint = (
                    f"Permission denied (403). Open your Google Sheet -> Share -> add `{sa_email}` as **Editor**."
                )
            elif status_code == 404:
                hint = f"Spreadsheet ID `{args.spreadsheet_id}` not found (404). Check GOOGLE_SHEET_ID."
            else:
                hint = f"Google Sheets HTTP {status_code}: {str(exc)[:220]}"
            checks.append(("2. Google Sheet Connection", False, hint))
            critical_failure = True
        except Exception as exc:
            checks.append(("2. Google Sheet Connection", False, str(exc)))
            critical_failure = True
    else:
        checks.append(("2. Google Sheet Connection", False, "Skipped because Service Account JSON is missing/invalid."))

    # 3. Check YouTube Project 1 OAuth
    yt_clients: dict[int, object] = {}
    p1_ok, p1_msg, p1_client = probe_youtube_project(1)
    checks.append(("3. YouTube Project 1 (Uploads 1–6)", p1_ok, p1_msg))
    if p1_ok and p1_client is not None:
        yt_clients[1] = p1_client

    # 4. Check YouTube Project 2 OAuth (optional if <=6 videos/day, recommended for 7-11+/day)
    p2_configured = any(
        os.getenv(k, "").strip()
        for k in ("YOUTUBE_CLIENT_2_ID", "YOUTUBE_CLIENT_2_SECRET", "YOUTUBE_CLIENT_2_REFRESH_TOKEN")
    )
    if p2_configured:
        p2_ok, p2_msg, p2_client = probe_youtube_project(2)
        checks.append(("4. YouTube Project 2 (Uploads 7–11+)", p2_ok, p2_msg))
        if p2_ok and p2_client is not None:
            yt_clients[2] = p2_client
    else:
        checks.append(
            (
                "4. YouTube Project 2 (Uploads 7–11+)",
                True,
                "Not set yet — uploads 1–6/day work with Project 1; add YOUTUBE_CLIENT_2_* for 11 videos/day.",
            )
        )

    if not yt_clients:
        critical_failure = True

    # 4b. Check Instagram Reels Auto-Poster (optional — cross-posts 9:16 Shorts automatically)
    ig_ok, ig_msg, ig_creds = probe_instagram_account()
    checks.append(("5. Instagram Reels Auto-Poster", ig_ok, ig_msg))

    # 5. Inspect Sheet headers & Ready rows
    col_map = detect_column_map(values[0]) if values else detect_column_map([])
    ready_rows: list[dict] = []
    if len(values) > 1:
        for idx, row in enumerate(values[1:], start=2):
            if not any(str(c or "").strip() for c in row):
                continue

            def cell(key: str) -> str:
                c_idx = col_map[key]
                return str(row[c_idx]).strip() if c_idx < len(row) else ""

            status = cell("status")
            is_targeted_row = args.row_index > 1 and idx == args.row_index
            is_ready_row = status.lower() == "ready"
            if (args.row_index > 1 and is_targeted_row) or (args.row_index <= 1 and is_ready_row):
                ready_rows.append(
                    {
                        "row_number": idx,
                        "row_id": cell("row_id") or f"ROW-{idx}",
                        "date_ist": cell("date_ist"),
                        "format": cell("format") or "Short",
                        "title": cell("title"),
                        "description": cell("description"),
                        "tags": cell("tags"),
                        "video_url": cell("video_url"),
                        "thumb_url": cell("thumb_url"),
                        "sched_time": cell("sched_time") or "09:00",
                        "existing_yt_id": cell("yt_id"),
                    }
                )

    if sheets is not None:
        missing_url_count = sum(1 for r in ready_rows if not r["video_url"] or not r["title"])
        if args.row_index > 1:
            queue_detail = (
                f"Single-row mode targeting **Row #{args.row_index}** ({len(ready_rows)} matched)"
            )
        else:
            queue_detail = f"Found **{len(ready_rows)}** `Ready` row(s) in `{active_tab}`"
        if missing_url_count > 0:
            queue_detail += f" ({missing_url_count} missing Title or Video URL)"
        checks.append(("5. Sheet Queue Readiness", True, queue_detail))
    else:
        checks.append(("5. Sheet Queue Readiness", False, "Could not inspect rows (Google Sheet not connected)."))

    checks.append(
        (
            "6. Daily Autopilot Cron",
            True,
            "Scheduled daily at **07:37 AM IST** (`07 2 * * *` UTC) + **08:12 AM IST** backup (`42 2 * * *` UTC) via `.github/workflows/daily_autopilot.yml`",
        )
    )

    if is_check_mode:
        if ready_rows:
            extra_lines.append("### Ready Rows Detected (Dry Run — No Videos Uploaded)")
            for r in ready_rows[:15]:
                iso, shifted = build_publish_iso(r["date_ist"], r["sched_time"])
                url_state = "URL OK" if r["video_url"] else "MISSING VIDEO URL"
                extra_lines.append(
                    f"- Row #{r['row_number']} (`{r['row_id']}`): **{r['title'] or '(Untitled)'}** · {r['format']} · `{iso}` ({url_state})"
                )
        write_github_summary(checks, extra_lines)
        if critical_failure:
            sys.exit(1)
        return

    if critical_failure or sheets is None:
        extra_lines.append("### Upload Stopped — Fix the ❌ FAIL item(s) above and re-run.")
        write_github_summary(checks, extra_lines)
        sys.exit(1)

    if not ready_rows:
        extra_lines.append("No rows have `Status = Ready` right now. Nothing to upload.")
        write_github_summary(checks, extra_lines)
        return

    # 6. Process & Upload all matched rows
    uploads_per_date: dict[str, int] = {}
    past_shift_count = 0
    uploaded_count = 0
    failed_count = 0
    extra_lines.append("### Upload Results")

    for r in ready_rows:
        idx = r["row_number"]
        row_id = r["row_id"]
        title = r["title"]
        video_url = r["video_url"]

        if not title or not video_url:
            msg = "Missing required Title or Video URL / Drive Link."
            update_sheet_row_result(
                sheets, args.spreadsheet_id, active_tab, idx, col_map, "Failed", r["existing_yt_id"], msg
            )
            extra_lines.append(f"- ❌ Row #{idx} (`{row_id}`): {msg}")
            failed_count += 1
            continue

        date_key = r["date_ist"] or datetime.now(IST_TZ).strftime("%Y-%m-%d")
        day_count = uploads_per_date.get(date_key, 0)
        project_num = 1 if day_count < 6 else 2
        uploads_per_date[date_key] = day_count + 1

        if project_num not in yt_clients:
            project_num = 1 if 1 in yt_clients else 2

        publish_iso, was_shifted = build_publish_iso(
            r["date_ist"], r["sched_time"], past_shift_index=past_shift_count
        )
        if was_shifted:
            past_shift_count += 1
        tags = [t.strip() for t in r["tags"].split(",") if t.strip()]

        print(
            f"[sheet_uploader] Row {idx} ({row_id}) -> Project {project_num} | {r['format']} | {publish_iso} | {title}"
        )

        try:
            update_sheet_row_result(
                sheets, args.spreadsheet_id, active_tab, idx, col_map, "Uploading", r["existing_yt_id"], ""
            )

            with tempfile.TemporaryDirectory(prefix="kathaflow_") as tmp:
                tmp_dir = Path(tmp)
                video_path = download_asset(video_url, tmp_dir / "video.mp4")

                thumb_path: Path | None = None
                if r["thumb_url"]:
                    thumb_ext = (
                        ".jpg"
                        if ".jpg" in r["thumb_url"].lower() or ".jpeg" in r["thumb_url"].lower()
                        else ".png"
                    )
                    thumb_path = download_asset(r["thumb_url"], tmp_dir / f"thumb{thumb_ext}")

                video_id, thumb_note = upload_video_to_youtube(
                    yt_clients[project_num],
                    video_file=video_path,
                    thumbnail_file=thumb_path,
                    title=title,
                    description=r["description"],
                    tags=tags,
                    publish_at_iso=publish_iso,
                )

                ig_note = ""
                is_short_format = "full" not in r["format"].lower() and "16:9" not in r["format"].lower()
                if ig_creds is not None and is_short_format:
                    try:
                        ig_ref = upload_reel_to_instagram(
                            ig_account_id=ig_creds[0],
                            ig_access_token=ig_creds[1],
                            video_url=video_url,
                            title=title,
                            description=r["description"],
                            tags=tags,
                        )
                        ig_note = f" | IG Reel: {ig_ref}"
                    except Exception as ig_exc:
                        print(f"[sheet_uploader] IG Reel skipped for Row {idx}: {ig_exc}")
                        ig_note = f" | IG skipped: {str(ig_exc)[:90]}"

                shift_note = " (past slot auto-shifted +15m)" if was_shifted else ""
                note = f"Scheduled via Project {project_num} ({publish_iso}){shift_note}{thumb_note}{ig_note}"
                update_sheet_row_result(
                    sheets, args.spreadsheet_id, active_tab, idx, col_map, "Scheduled", video_id, note
                )
                extra_lines.append(
                    f"- ✅ Row #{idx} (`{row_id}`): **{title}** -> https://youtu.be/{video_id} (Project {project_num}, `{publish_iso}`){ig_note}"
                )
                uploaded_count += 1
        except Exception as exc:
            err_msg = str(exc)
            print(f"[sheet_uploader] ERROR Row {idx}: {err_msg}")
            update_sheet_row_result(
                sheets,
                args.spreadsheet_id,
                active_tab,
                idx,
                col_map,
                "Failed",
                r["existing_yt_id"],
                err_msg,
            )
            extra_lines.append(f"- ❌ Row #{idx} (`{row_id}`): **{title}** — `{err_msg[:220]}`")
            failed_count += 1

    extra_lines.append(
        f"\n**Summary:** {uploaded_count} uploaded & scheduled, {failed_count} failed."
    )
    write_github_summary(checks, extra_lines)

    if uploaded_count == 0 and failed_count > 0:
        sys.exit(1)


if __name__ == "__main__":
    main()
