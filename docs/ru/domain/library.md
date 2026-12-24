# Библиотека: audio, transcripts, summaries

**Библиотека (library)** — org-scoped хранилище пользовательских артефактов. Конвейер: **Audio → Transcript → Summary**.

## Audio

### Загрузка

`POST /audios` — multipart `file`

| Правило | Значение |
| ------- | -------- |
| Разрешённые расширения | `.wav`, `.mp3`, `.m4a`, `.webm`, `.ogg`, `.flac`, `.opus` |
| Макс. размер | `min(tariff.max_upload_bytes, 1 GiB)` |
| Хранение | `STORAGE_BACKEND=local`: `{DATA_DIR}/uploads/{audio_id}/original{suffix}`. `STORAGE_BACKEND=s3`: `s3://{bucket}/uploads/{audio_id}/original{suffix}` (SSE при upload). |

Неверное расширение → `invalid_file`. Превышение лимита → `payload_too_large`.

#### Web UI: запись с микрофона

На странице библиотеки доступна запись в браузере (`MediaRecorder`): **WebM** в Chromium/Firefox, **M4A**, если Safari отдаёт `audio/mp4`. Blob загружается тем же `POST /audios` с полем формы **`from_microphone=true`**; hub прогоняет тот же **ffmpeg → MP3**, что и для video upload, и сохраняет **`original.mp3`**. Сервер автоматически ставит тег **`mic`** (см. [теги источника ingest](#теги-источника-ingest-автоматически)). Смена устройства ввода в сессии перезапускает запись (аудио до смены в этой сессии отбрасывается).

#### Web UI: запись звука встречи / вкладки

С той же карточки можно захватить звук общей вкладки или окна (`getDisplayMedia({ video: true, audio: true })`), при желании смешать микрофон и загрузить с **`from_microphone=true`** и **`from_tab_capture=true`** (тег **`tab-rec`**). **Звук** шаринга сейчас отдают настольные браузеры на Chromium (Chrome, Edge). Safari и Firefox открывают диалог трансляции, но обычно возвращают только видео. Интерфейс эвристически определяет браузер и предупреждает, если звук вкладки маловероятен; проверка неточная.

### Endpoints

| Method | Path | Доступ |
| ------ | ---- | ------ |
| GET | `/audios` | Список видимых (см. роли) |
| GET | `/audios/{id}` | Детали + id transcript |
| GET | `/audios/{id}/file` | Поток или скачивание оригинала (`?download=true`) |
| POST | `/audios/{id}/hide` | Владелец |
| POST | `/audios/{id}/unhide` | Владелец |
| GET | `/audios/{id}/delete-impact` | Владелец или org_admin — превью перед удалением |
| DELETE | `/audios/{id}` | Владелец или org_admin — жёсткое удаление файла |

Query `include_hidden=true` в списке включает скрытые объекты владельца.

### Доступность transcribe

`can_transcribe` в деталях audio равен `true`, пока blob существует в storage (`STORAGE_BACKEND=local` или `s3`).

## Transcripts

Создаются успешными **transcribe tasks**, не загружаются напрямую.

- Utterances хранятся зашифрованными в БД как JSON-массив: `[{ "speaker": "...", "text": "..." }, ...]`
- `source_audio_id` ссылается на источник (nullable после hard-delete audio через SET NULL)
- GET detail возвращает расшифрованные `utterances` + связанные summaries

Опциональное поле `title`; редактирование через `PATCH /transcripts/{id}`. Export: `GET /transcripts/{id}/export?format=txt|json`.

Hide/unhide — как у audio. Delete — владелец или org_admin; перед удалением в UI показывается impact (шары, связанные summaries, активные summarize-задачи).

## Summaries

Создаются успешными **summarize tasks**.

| Поле | Примечания |
| ---- | ---------- |
| `skill_ids` | JSON-список UUID навыков |
| `edited` | `true`, если пользователь PATCHил body |
| `source_transcript_id` | Происхождение |

### Редактирование

`PATCH /summaries/{id}` — владелец или org_admin может обновить `body` и/или `title`. Изменение body устанавливает `edited=true`, перешифровывает body, запись в audit log.

### Hide / export

Тот же hide/unhide, что у audio и transcripts. Список поддерживает `include_hidden=true`. Export: `GET /summaries/{id}/export?format=md|txt` (убирает markdown code fences из вывода воркера).

### Удаление

Владелец или org_admin — hard delete. `GET /summaries/{id}/delete-impact` возвращает получателей share и флаг активной публичной ссылки; в UI — та же модалка подтверждения, что для audio/transcript.

## Шаринг

Поделиться audio, transcript, summary или персональным skill с коллегами в org:

```json
POST /shares
{
  "object_type": "transcript",
  "object_id": "...",
  "to_user_ids": ["...", "..."]
}
```

Получатели получают read-доступ (и могут использовать расшаренный transcript в summarize, если есть доступ к навыкам). Ответ: `{ "ids": ["share_id", ...] }`.

При шаринге **transcript** с `source_audio_id` hub автоматически создаёт share на связанное **audio** (прослушивание и transcribe по тем же правилам, что и при прямом шаринге audio). Отзыв share на transcript (`DELETE /shares/{share_id}`) снимает парный share на это audio для той же пары from/to.

Список получателей: `GET /shares?object_type=...&object_id=...` (владелец). UI показывает получателей и позволяет отозвать доступ.

Отзыв: `DELETE /shares/{share_id}` — владелец или получатель.

## Личные теги

Метки пользователя на audio, transcript и summary (не шаринг, не org ACL). Можно помечать всё, к чему есть read-доступ, в том числе расшаренное. В UI — фильтр в библиотеке и блок на карточке объекта.

- Каталог: `GET /tags` (переименование/удаление через `PATCH` / `DELETE`)
- Назначение: `PUT /object-tags` заменяет набор тегов на объекте
- Фильтр списков: `?tag=` на `/audios`, `/transcripts`, `/summaries`

### Теги источника ingest (автоматически)

При создании **audio** hub **добавляет** один тег по источнику (только владельцу). Имена — lowercase slug (`app/services/source_tags.py`; константы `upload` / `mic` синхронны с `web/src/constants/userTags.ts`).

| Источник | Тег |
| -------- | --- |
| Upload файла (`POST /audios`, MCP upload) | `upload` |
| Микрофон (`from_microphone=true`) | `mic` |
| Захват вкладки/окна (`from_tab_capture=true`) | `tab-rec` |
| Успешная задача **import** по URL | id extractor yt-dlp в нижнем регистре (`youtube`, `rutube`, `tiktok`, …) |
| Успешная **capture** встречи | id connector capture (`jitsi`, `telemost`, `zoom`, `meet`, …) |

### Дополнительные теги (import / capture по URL)

На **Library** в строке ingest (URL видео или встречи) — **«Доп. теги»**: модальное окно (каталог и «Новый тег…») перед **Import** / capture. Выбор передаётся в `user_tags` в `POST /tasks/import` или `POST /tasks/capture` и **добавляется** на новый audio при успехе (автотег источника — отдельно). Upload и микрофон это поле не используют; после upload — `PUT /object-tags`.

При успешных **transcribe** / **summarize** теги на новый transcript или summary копируются один раз с родителя (как и ручные). Редактирование по-прежнему через `PUT /object-tags` (полная замена на объекте).

### Pipeline ingest (UI Library)

На карточке ingest в **Library** — сворачиваемый **pipeline** (`localStorage` `idigest-ingest-pipeline`; логика в `web/src/pipeline.ts`):

| Настройка | Эффект на import / capture |
| --------- | -------------------------- |
| Pipeline выкл. | только `POST /tasks/import` или `/tasks/capture` |
| Включён **Transcribe** | `transcribe: true`; после появления audio hub ставит transcribe |
| Выбран один skill (radio) | `skill_ids: ["…"]`, не больше одного id (`normalizePipeline`); summarize после transcribe |

Выбор skill — **`SummarizeSkillRadioGroup`** (есть строка «только transcribe»). Тот же контрол на **Transcript** при ручном summarize. Отдельно `idigest-summarize-skills` хранит последний skill для transcript.

После постановки задачи **Task** может продолжить цепочку по snapshot в session (`idigest-ingest-pipeline-run`). В HTTP API и MCP по-прежнему допустим массив `skill_ids[]`; в UI Library сознательно ограничение **одним** skill.

При hard delete объекта снимаются tag links на этом объекте у всех пользователей. См. [Library API](../api/library.md#личные-теги-без-acl) и [MCP](../api/mcp.md#личные-теги).

## Публичные ссылки на summary

Владелец может опубликовать **read-only гостевой URL** на summary (не полный org sharing). Нужны **Публичный URL** и org `allow_public_links` (org_admin может выключить в **Org → Settings**).

| Контроль | Кто |
| -------- | --- |
| Создать / заменить ссылку | Владелец summary |
| Посмотреть метаданные ссылки | Владелец или org_admin |
| Отозвать | Владелец или org_admin |
| Список ссылок org | Страница **Public links** — member видит свои; org_admin — все |
| Org-wide revoke | Владелец (свои) или org_admin (любые) через `/org/public-links/{id}` |

Опционально **PIN** (4–6 цифр) и **срок** (`expires_in_days`, по умолчанию 7 при создании). URL: `{public_url}/public/summary/{token}`. Разблокировка PIN ставит короткоживущую cookie (30 мин).

Если org отключил public links или сброшен Public URL, ссылки перестают работать (`not_found` для гостей). Удаление summary отзывает ссылку.

Audit: `summary.public_link.create`, `summary.public_link.revoke`, `summary.public_link.view`, `org.public_links_policy`.

## Резервная копия профиля

`GET /me/backup` — ZIP или TGZ своих transcripts, summaries и/или personal skills (страница Profile в UI). `POST /me/backup/restore` — загрузка того же формата обратно.

## Алгоритм видимости списка

Для org member (не admin):

1. Включить, если владелец
2. Включить, если расшарено пользователю
3. Если владелец и скрыто (и нет `include_hidden`), исключить

org admin видит все строки org независимо от share/hide.

## Каскад hard delete

`hard_delete_audio` / `hard_delete_transcript` / `hard_delete_summary` в `app/services/artifacts.py`:

- Удаляет файлы, строки БД, shares, hidden_items, user tag links на этом объекте
- Выполняющиеся задачи, ссылающиеся на артефакт, могут получить `skip_persist` / `source_deleted`

Удаление снимает shares и tag links; у получателей объект исчезает из библиотеки. Audio delete **не** удаляет transcripts (остаются без `source_audio_id`, title из имени файла при необходимости). Transcript delete **не** удаляет summaries. Списания usage за уже выполненные задачи не откатываются.

Превью: `app/services/artifact_impact.py`, ответ `LibraryArtifactDeleteImpactResponse` — см. [Library API](../api/library.md#превью-перед-удалением).

MCP tools покрывают тот же CRUD библиотеки (list/get/upload/import/update/delete) через `/mcp`. См. [MCP API](../api/mcp.md).

## Связанные страницы

- [Задачи](tasks.md)
- [Навыки](skills.md)
- [Library API](../api/library.md)
- [MCP tools](../api/mcp.md)
