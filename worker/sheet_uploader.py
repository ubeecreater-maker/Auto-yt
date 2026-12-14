#!/usr/bin/env python3
"""
KathaFlow Studio — Autonomous Google Sheet -> YouTube Uploader & Scheduler

Workflow:
1. Your nightly Gemini Scheduled Task generates videos/thumbnails and fills rows in your Google Sheet
   with Status = "Ready".
2. This worker runs daily via GitHub Actions (07:00 AM IST) or on-demand from the Web Dashboard.
3. For every row with Status == "Ready":
   - Downloads the video (.mp4) and optional custom thumbnail (.png/.jpg) from a direct HTTPS link
     or Google Drive share link.
   - Routes uploads across Dual Google Cloud YouTube Projects to stay under 10,000 quota units/project:
       * Project 1 (YOUTUBE_CLIENT_1_*): first 6 videos per day
       * Project 2 (YOUTUBE_CLIENT_2_*): remaining videos (7-11+)
   - Uploads & schedules on YouTube (privacyStatus='private', publishAt=ISO-8601 +05:30 IST,
     containsSyntheticMedia=True) and applies custom thumbnail via thumbnails.set().
   - Writes back Status='Scheduled', real YouTube Video ID, and Notes directly into the Google Sheet!
"""
import argparse
import json
import os
import re
import tempfile
from pathlib import Path
from urllib.parse import urlparse

import requests
from dotenv import load_dotenv
from google.auth.transport.requests import Request
from google.oauth2 import service_account
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload

load_dotenv()

DEFAULT_SPREADSHEET_ID = "1vcyFPKdVlmTrFmZS693RogyPLUGptKCuxkPkIVCOrBE"
SHEETS_SCOPES = ["https://www.googleapis.com/auth/spreadsheets"]
YOUTUBE_SCOPES = [
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube",
]

DRIVE_PATTERNS = [
    re.compile(r"drive\.google\.com/file/d/([a-zA-Z0-9_-]{10,})", re.I),
    re.compile(r"drive\.google\.com/open\?id=([a-zA-Z0-9_-]{10,})", re.I),
    re.compile(r"drive\.google\.com/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]{10,})", re.I),
]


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
            "Received an HTML page instead of a media file. Make sure your Google Drive file sharing is set to 'Anyone with the link can view'."
        )

    with dest_path.open("wb") as fh:
        for chunk in resp.iter_content(chunk_size=1024 * 1024):
            if chunk:
                fh.write(chunk)

    if dest_path.stat().st_size == 0:
        raise RuntimeError(f"Downloaded file is empty: {clean_url}")
    return dest_path


def build_sheets_service():
    sa_raw = os.getenv("GOOGLE_SERVICE_ACCOUNT_JSON", "").strip()
    if not sa_raw:
        raise RuntimeError(
            "GOOGLE_SERVICE_ACCOUNT_JSON is required in environment secrets so the worker can read/update your Google Sheet."
        )
    sa_info = json.loads(sa_raw)
    creds = service_account.Credentials.from_service_account_info(
        sa_info, scopes=SHEETS_SCOPES
    )
    return build("sheets", "v4", credentials=creds)


def build_youtube_client(project_num: int):
    prefix = f"YOUTUBE_CLIENT_{project_num}"
    client_id = os.getenv(f"{prefix}_ID", "").strip()
    client_secret = os.getenv(f"{prefix}_SECRET", "").strip()
    refresh_token = os.getenv(f"{prefix}_REFRESH_TOKEN", "").strip()

    if not all([client_id, client_secret, refresh_token]):
        raise RuntimeError(
            f"Missing YouTube OAuth credentials for {prefix} (ID, SECRET, REFRESH_TOKEN)."
        )

    creds = Credentials(
        token=None,
        refresh_token=refresh_token,
        token_uri="https://oauth2.googleapis.com/token",
        client_id=client_id,
        client_secret=client_secret,
        scopes=YOUTUBE_SCOPES,
    )
    creds.refresh(Request())
    return build("youtube", "v3", credentials=creds)


def update_sheet_row_result(
    sheets_service,
    spreadsheet_id: str,
    tab_name: str,
    row_number: int,
    status: str,
    video_id: str,
    notes: str,
) -> None:
    escaped_tab = tab_name.replace("'", "''")
    cell_range = f"'{escaped_tab}'!J{row_number}:L{row_number}"
    sheets_service.spreadsheets().values().update(
        spreadsheetId=spreadsheet_id,
        range=cell_range,
        valueInputOption="USER_ENTERED",
        body={"values": [[status, video_id, notes[:400]]]},
    ).execute()


def build_publish_iso(date_ist: str, time_ist: str) -> str:
    clean_date = date_ist.strip()
    clean_time = time_ist.strip() if re.match(r"^\d{2}:\d{2}$", time_ist.strip()) else "09:00"
    return f"{clean_date}T{clean_time}:00+05:30"


def upload_video_to_youtube(
    youtube,
    video_file: Path,
    thumbnail_file: Path | None,
    title: str,
    description: str,
    tags: list[str],
    publish_at_iso: str,
) -> str:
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

    if thumbnail_file and thumbnail_file.exists():
        ext = thumbnail_file.suffix.lower()
        mime = "image/jpeg" if ext in (".jpg", ".jpeg") else "image/png"
        youtube.thumbnails().set(
            videoId=video_id,
            media_body=MediaFileUpload(str(thumbnail_file), mimetype=mime),
        ).execute()

    return video_id


def resolve_sheet_tab(sheets_service, spreadsheet_id: str, preferred_tab: str) -> str:
    """Dynamically resolves the worksheet tab name so the uploader never crashes on tab name mismatches."""
    meta = (
        sheets_service.spreadsheets()
        .get(spreadsheetId=spreadsheet_id, fields="sheets.properties.title")
        .execute()
    )
    tabs = [
        s.get("properties", {}).get("title", "").strip()
        for s in meta.get("sheets", [])
        if s.get("properties", {}).get("title", "").strip()
    ]
    if not tabs:
        return preferred_tab or "VideoQueue"
    if preferred_tab and preferred_tab in tabs:
        return preferred_tab
    print(f"[sheet_uploader] Tab '{preferred_tab}' not found; using first tab '{tabs[0]}'.")
    return tabs[0]


def main() -> None:
    parser = argparse.ArgumentParser(description="Upload Ready Google Sheet rows to YouTube")
    parser.add_argument(
        "--spreadsheet-id",
        default=os.getenv("GOOGLE_SHEET_ID", "").strip() or DEFAULT_SPREADSHEET_ID,
    )
    parser.add_argument("--sheet-tab", default=os.getenv("GOOGLE_SHEET_TAB", "VideoQueue").strip())
    parser.add_argument(
        "--dry-run",
        action="store_true",
        default=os.getenv("SKIP_YOUTUBE_UPLOAD", "false").lower() == "true",
    )
    args = parser.parse_args()

    if not args.spreadsheet_id:
        raise RuntimeError("GOOGLE_SHEET_ID is not set. Pass --spreadsheet-id or set GOOGLE_SHEET_ID secret.")

    sheets = build_sheets_service()
    active_tab = resolve_sheet_tab(sheets, args.spreadsheet_id, args.sheet_tab)
    args.sheet_tab = active_tab
    escaped_tab = active_tab.replace("'", "''")
    result = (
        sheets.spreadsheets()
        .values()
        .get(spreadsheetId=args.spreadsheet_id, range=f"'{escaped_tab}'!A1:L500")
        .execute()
    )
    values = result.get("values", [])
    if len(values) <= 1:
        print("[sheet_uploader] Google Sheet has no data rows yet. Nothing to upload.")
        return

    yt_clients: dict[int, object] = {}
    uploads_per_date: dict[str, int] = {}
    processed = 0

    for idx, row in enumerate(values[1:], start=2):
        padded = row + [""] * (12 - len(row))
        (
            row_id,
            date_ist,
            fmt,
            title,
            description,
            tags_raw,
            video_url,
            thumb_url,
            sched_time,
            status,
            existing_yt_id,
            _notes,
        ) = [str(c).strip() for c in padded[:12]]

        if status.lower() != "ready":
            continue

        if not title or not video_url:
            update_sheet_row_result(
                sheets,
                args.spreadsheet_id,
                args.sheet_tab,
                idx,
                "Failed",
                existing_yt_id,
                "Missing required Title or Video URL / Drive Link.",
            )
            continue

        day_count = uploads_per_date.get(date_ist, 0)
        project_num = 1 if day_count < 6 else 2
        uploads_per_date[date_ist] = day_count + 1

        # Fallback to Project 1 if Project 2 is not configured yet
        if project_num == 2 and not os.getenv("YOUTUBE_CLIENT_2_REFRESH_TOKEN"):
            project_num = 1

        publish_iso = build_publish_iso(date_ist, sched_time)
        tags = [t.strip() for t in tags_raw.split(",") if t.strip()]

        print(
            f"[sheet_uploader] Row {idx} ({row_id}) -> Project {project_num} | {fmt} | {publish_iso} | {title}"
        )

        if args.dry_run:
            print(f"[sheet_uploader] Dry run enabled: skipping download/upload for Row {idx}.")
            processed += 1
            continue

        try:
            update_sheet_row_result(
                sheets, args.spreadsheet_id, args.sheet_tab, idx, "Uploading", existing_yt_id, ""
            )

            with tempfile.TemporaryDirectory(prefix="kathaflow_") as tmp:
                tmp_dir = Path(tmp)
                video_path = download_asset(video_url, tmp_dir / "video.mp4")

                thumb_path: Path | None = None
                if thumb_url:
                    thumb_ext = ".jpg" if ".jpg" in thumb_url.lower() or ".jpeg" in thumb_url.lower() else ".png"
                    thumb_path = download_asset(thumb_url, tmp_dir / f"thumb{thumb_ext}")

                if project_num not in yt_clients:
                    yt_clients[project_num] = build_youtube_client(project_num)

                video_id = upload_video_to_youtube(
                    yt_clients[project_num],
                    video_file=video_path,
                    thumbnail_file=thumb_path,
                    title=title,
                    description=description,
                    tags=tags,
                    publish_at_iso=publish_iso,
                )

                update_sheet_row_result(
                    sheets,
                    args.spreadsheet_id,
                    args.sheet_tab,
                    idx,
                    "Scheduled",
                    video_id,
                    f"Scheduled via Project {project_num} ({publish_iso})",
                )
                print(f"[sheet_uploader] SUCCESS Row {idx} -> https://youtu.be/{video_id}")
                processed += 1
        except Exception as exc:
            err_msg = str(exc)
            print(f"[sheet_uploader] ERROR Row {idx}: {err_msg}")
            update_sheet_row_result(
                sheets,
                args.spreadsheet_id,
                args.sheet_tab,
                idx,
                "Failed",
                existing_yt_id,
                err_msg,
            )

    print(f"[sheet_uploader] Completed. Processed {processed} ready video(s).")


if __name__ == "__main__":
    main()
