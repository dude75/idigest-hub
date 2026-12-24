# Library: audio, transcripts, summaries

The **library** is the org-scoped store of user artifacts. Pipeline: **Audio → Transcript → Summary**.

## Audio

### Upload

`POST /audios` — multipart `file`

| Rule | Value |
| ---- | ----- |
| Allowed extensions | `.wav`, `.mp3`, `.m4a`, `.webm`, `.ogg`, `.flac`, `.opus` |
| Max size | `min(tariff.max_upload_bytes, 1 GiB)` |
| Storage | `STORAGE_BACKEND=local`: `{DATA_DIR}/uploads/{audio_id}/original{suffix}`. `STORAGE_BACKEND=s3`: `s3://{bucket}/uploads/{audio_id}/original{suffix}` (SSE on upload). |

Invalid extension → `invalid_file`. Over limit → `payload_too_large`.

#### Web UI: record from microphone

On the library page, users can record in the browser (`MediaRecorder`): **WebM** in Chromium/Firefox, **M4A** when Safari exposes `audio/mp4`. The blob is uploaded via the same `POST /audios` path with form field **`from_microphone=true`**; the hub runs the same **ffmpeg → MP3** extract as video upload and stores **`original.mp3`**. The server auto-tags the new audio with **`mic`** (see [ingest source tags](#ingest-source-tags-automatic)). Switching the input device mid-session restarts capture (prior audio in that session is discarded).

#### Web UI: record meeting / tab audio

The same ingest card can capture audio from a shared tab or window (`getDisplayMedia({ video: true, audio: true })`), optionally mix the microphone, and upload with **`from_microphone=true`** and **`from_tab_capture=true`** (tag **`tab-rec`**). Display **audio** is currently returned by Chromium desktop browsers (Chrome, Edge). Safari and Firefox can open the share dialog but typically return video only. The UI uses a browser heuristic and warns when tab audio is unlikely; the check is not exact.

### Endpoints

| Method | Path | Access |
| ------ | ---- | ------ |
| GET | `/audios` | List visible (see roles) |
| GET | `/audios/{id}` | Detail + transcript ids |
| GET | `/audios/{id}/file` | Stream or download original (`?download=true`) |
| POST | `/audios/{id}/hide` | Owner |
| POST | `/audios/{id}/unhide` | Owner |
| GET | `/audios/{id}/delete-impact` | Owner or org_admin — preview before delete |
| DELETE | `/audios/{id}` | Owner or org_admin — hard delete file |

Query `include_hidden=true` on list includes owner's hidden items.

### Transcribe eligibility

`can_transcribe` on audio detail is true when the blob still exists in storage (`STORAGE_BACKEND=local` or `s3`).

## Transcripts

Created by successful **transcribe tasks**, not uploaded directly.

- Utterances stored encrypted in DB as JSON array: `[{ "speaker": "...", "text": "..." }, ...]`
- `source_audio_id` links back (nullable after audio hard-delete via SET NULL)
- GET detail returns decrypted `utterances` + linked summaries

Optional `title` field; editable via `PATCH /transcripts/{id}`. Export: `GET /transcripts/{id}/export?format=txt|json`.

Hide/unhide match audio. Delete: owner or org_admin; UI shows impact preview (shares, linked summaries, active summarize tasks).

## Summaries

Created by successful **summarize tasks**.

| Field | Notes |
| ----- | ----- |
| `skill_ids` | JSON list of skill UUIDs used |
| `edited` | True if user PATCHed body |
| `source_transcript_id` | Provenance |

### Edit

`PATCH /summaries/{id}` — owner or org_admin can update `body` and/or `title`. Body edit sets `edited=true`, re-encrypts body, audit log entry.

### Hide / export

Same hide/unhide pattern as audio and transcripts. List supports `include_hidden=true`. Export: `GET /summaries/{id}/export?format=md|txt` (strips markdown code fences from worker output).

### Delete

Owner or org_admin — hard delete. `GET /summaries/{id}/delete-impact` lists share recipients and whether a public link is active; UI uses the same confirmation modal as audio/transcript.

## Sharing

Share audio, transcript, summary, or personal skill with org colleagues:

```json
POST /shares
{
  "object_type": "transcript",
  "object_id": "...",
  "to_user_ids": ["...", "..."]
}
```

Recipients gain read access (and can use shared transcript in summarize if they have skill access). Response: `{ "ids": ["share_id", ...] }`.

Sharing a **transcript** with `source_audio_id` also creates a share on the linked **audio** (playback and transcribe follow the same rules as a direct audio share). Revoking the transcript share (`DELETE /shares/{share_id}`) removes the paired audio share for the same from/to users.

List recipients: `GET /shares?object_type=...&object_id=...` (owner). UI shows recipients and allows revoke.

Revoke: `DELETE /shares/{share_id}` — owner or recipient.

## Personal tags

Per-user labels on audio, transcripts, and summaries (not shared, not org-wide ACL). You can tag anything you can read, including items shared to you. Tags appear in the UI library filter and on object detail pages.

- Catalog: `GET /tags` (rename/delete via `PATCH` / `DELETE`)
- Assign: `PUT /object-tags` replaces the tag set on one object
- Filter lists: `?tag=` on `/audios`, `/transcripts`, `/summaries`

### Ingest source tags (automatic)

When **audio** is created, the hub **appends** one tag for the ingest source (owner only). Names are lowercase slugs (`app/services/source_tags.py`; `upload` / `mic` constants sync with `web/src/constants/userTags.ts`).

| Source | Tag |
| ------ | --- |
| File upload (`POST /audios`, MCP upload) | `upload` |
| Microphone (`from_microphone=true`) | `mic` |
| Tab/window capture (`from_tab_capture=true`) | `tab-rec` |
| Successful URL **import** task | yt-dlp extractor id lowercased (e.g. `youtube`, `rutube`, `tiktok`) |
| Successful meeting **capture** task | capture connector id (e.g. `jitsi`, `telemost`, `zoom`, `meet`) |

### Optional extra tags (URL import / capture)

On **Library**, the ingest row (video or meeting URL) has **Extra tags**: a modal to pick existing tags or create new ones before **Import** / capture. Choices are sent as `user_tags` on `POST /tasks/import` or `POST /tasks/capture` and **appended** on the new audio when the task succeeds (source tag still added automatically). Upload and microphone ingest do not use this field; use `PUT /object-tags` after upload if needed.

On successful **transcribe** / **summarize**, tags on the new transcript or summary are copied once from the parent object (same rules as manual tags). You can still edit tags with `PUT /object-tags` (full replace on that object).

### Ingest pipeline (Library UI)

The ingest card on **Library** includes a collapsible **pipeline** (browser `localStorage` key `idigest-ingest-pipeline`; logic in `web/src/pipeline.ts`):

| Setting | API effect on import / capture |
| ------- | ------------------------------ |
| Pipeline off | `POST /tasks/import` or `/tasks/capture` only |
| **Transcribe** checked | Adds `transcribe: true`; hub enqueues transcribe after audio exists |
| One summarize skill selected (radio list) | Adds `skill_ids: ["…"]` with **at most one** id (`normalizePipeline`); chains summarize after transcribe completes |

The skill picker is **`SummarizeSkillRadioGroup`** (includes a “transcribe only” row). The same control is used on **Transcript** when starting summarize manually. Separate preference `idigest-summarize-skills` stores the last skill for transcript flows.

After enqueue, the **Task** page can continue the chain using a session snapshot (`idigest-ingest-pipeline-run`). The HTTP API still accepts multiple `skill_ids[]` on `POST /tasks/summarize` and MCP; the Library UI intentionally limits selection to one skill.

Hard delete removes tag links on that object for all users. See [Library API](../api/library.md#personal-tags-no-acl) and [MCP personal tags](../api/mcp.md#personal-tags).

## Public summary links

Owners can publish a **read-only guest URL** for a summary (not full org sharing). Requires instance **Public URL** and org `allow_public_links` (org_admin can disable in **Org → Settings**).

| Control | Who |
| ------- | --- |
| Create / replace link | Summary owner |
| View link metadata | Owner or org_admin |
| Revoke | Owner or org_admin |
| List all org links | **Public links** page — members see own links; org_admin sees all |
| Org-wide revoke | Owner (own) or org_admin (any) via `/org/public-links/{id}` |

Optional **PIN** (4–6 digits) and **expiry** (`expires_in_days`, default 7 on create). URL shape: `{public_url}/public/summary/{token}`. PIN unlock sets a short-lived cookie (30 min).

When org disables public links or Public URL is cleared, existing links stop working (`not_found` for guests). Deleting the summary revokes the link.

Audit: `summary.public_link.create`, `summary.public_link.revoke`, `summary.public_link.view`, `org.public_links_policy`.

## Profile backup

`GET /me/backup` — ZIP or TGZ of owned transcripts, summaries, and/or personal skills (Profile page in UI). `POST /me/backup/restore` uploads the same archive format back.

## List visibility algorithm

For org members (non-admin):

1. Include if owner
2. Include if shared to user
3. If owner and hidden (and not `include_hidden`), exclude

Org admins see all org rows regardless of share/hide.

## Hard delete cascade

`hard_delete_audio` / `hard_delete_transcript` / `hard_delete_summary` in `app/services/artifacts.py`:

- Removes files, DB rows, shares, hidden_items, user tag links on that object
- Running tasks referencing artifact may get `skip_persist` / `source_deleted`

Delete removes shares and tag links; recipients lose access. Audio delete does **not** remove linked transcripts (they remain with `source_audio_id` cleared and title from filename when needed). Transcript delete does **not** remove summaries. Usage charges for completed work are not reversed.

Preview: `app/services/artifact_impact.py`, schema `LibraryArtifactDeleteImpactResponse` — [Library API](../api/library.md#delete-impact-preview).

MCP tools cover the same library CRUD (list/get/upload/import/update/delete) over `/mcp`. See [MCP API](../api/mcp.md).

## Related pages

- [Tasks](tasks.md)
- [Skills](skills.md)
- [Library API](../api/library.md)
- [MCP tools](../api/mcp.md)
