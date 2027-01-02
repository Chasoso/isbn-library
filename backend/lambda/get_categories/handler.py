from typing import Any

from shared.auth import get_user_id
from shared.categories import category_response, list_categories
from shared.logging_utils import log_error, log_request, log_response
from shared.responses import json_response


def handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    try:
        log_request("get_categories", event, context)
        user_id = get_user_id(event)
        items = list_categories(user_id)
        return log_response(
            "get_categories",
            json_response(200, {"items": [category_response(item) for item in items]}),
        )
    except Exception as error:
        log_error("get_categories", error)
        return log_response("get_categories", json_response(500, {"message": f"Failed to list categories: {error}"}))
