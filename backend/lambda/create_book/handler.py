from datetime import datetime, timezone
import json
from typing import Any

from botocore.exceptions import ClientError

from shared.auth import get_user_id
from shared.books import to_book_response
from shared.catalog import BOOK_FORMATS, DEFAULT_BOOK_FORMAT
from shared.categories import get_category
from shared.dynamo import get_books_table
from shared.isbn import normalize_isbn
from shared.logging_utils import log_error, log_request, log_response
from shared.responses import json_response
from shared.statuses import DEFAULT_READING_STATUS, READING_STATUSES
from shared.title_en import resolve_english_title


def build_item(user_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    item = {
        "userId": user_id,
        "isbn": payload["isbn"],
        "title": payload.get("title", ""),
        "author": payload.get("author", ""),
        "publisher": payload.get("publisher", ""),
        "publishedDate": payload.get("publishedDate", ""),
        "coverImageUrl": payload.get("coverImageUrl", ""),
        "bookFormat": payload.get("bookFormat", DEFAULT_BOOK_FORMAT),
        "categoryId": payload["categoryId"],
        "readingStatus": payload.get("readingStatus", DEFAULT_READING_STATUS),
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    item.update(resolve_english_title(payload))
    return item


def handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    try:
        log_request("create_book", event, context)
        user_id = get_user_id(event)
        payload = json.loads(event.get("body") or "{}")
        isbn = normalize_isbn(str(payload.get("isbn", "")))

        if not isbn:
            return log_response("create_book", json_response(400, {"message": "Invalid ISBN"}))

        book_format = str(payload.get("bookFormat", DEFAULT_BOOK_FORMAT))
        category_id = str(payload.get("categoryId", "")).strip()
        reading_status = str(payload.get("readingStatus", DEFAULT_READING_STATUS))

        if not category_id:
            return log_response("create_book", json_response(400, {"message": "Invalid categoryId"}))

        if book_format not in BOOK_FORMATS:
            return log_response("create_book", json_response(400, {"message": "Invalid bookFormat"}))

        category = get_category(user_id, category_id)
        if category is None:
            return log_response("create_book", json_response(400, {"message": "Invalid categoryId"}))

        if reading_status not in READING_STATUSES:
            return log_response("create_book", json_response(400, {"message": "Invalid readingStatus"}))

        payload["isbn"] = isbn
        payload["bookFormat"] = book_format
        payload["categoryId"] = category_id
        payload["readingStatus"] = reading_status
        item = build_item(user_id, payload)

        table = get_books_table()
        table.put_item(
            Item=item,
            ConditionExpression="attribute_not_exists(userId) AND attribute_not_exists(isbn)",
        )
        return log_response(
            "create_book",
            json_response(201, to_book_response(item, category_name=category["name"])),
        )
    except ClientError as error:
        if error.response["Error"]["Code"] == "ConditionalCheckFailedException":
            return log_response("create_book", json_response(409, {"message": "Book already exists"}))
        log_error("create_book", error, dependency="dynamodb")
        return log_response("create_book", json_response(500, {"message": f"Failed to create book: {error}"}))
    except Exception as error:
        log_error("create_book", error)
        return log_response("create_book", json_response(500, {"message": f"Failed to create book: {error}"}))
