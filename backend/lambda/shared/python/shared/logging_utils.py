from __future__ import annotations

import json
import re
import time
from contextvars import ContextVar
from datetime import datetime, timezone
from typing import Any

_REQUEST_CONTEXT: ContextVar[dict[str, Any] | None] = ContextVar(
    "isbn_library_request_log_context", default=None
)
_SAFE_IDENTIFIER = re.compile(r"[^A-Za-z0-9_.:-]")
_SAFE_ROUTE_KEY = re.compile(r"[^A-Za-z0-9_/$ {}-]")
_WARNING_ERROR_CODES = {
    "ThrottlingException",
    "TooManyRequestsException",
    "ServiceQuotaExceededException",
}


def _safe_identifier(value: Any) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    return _SAFE_IDENTIFIER.sub("_", value)[:128]


def _emit(level: str, event: str, **fields: Any) -> None:
    payload = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "level": level,
        "event": event,
        **{key: value for key, value in fields.items() if value is not None},
    }
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))


def _request_fields(context: dict[str, Any] | None) -> dict[str, Any]:
    if not context:
        return {}
    return {
        "lambdaRequestId": context.get("lambdaRequestId"),
        "apiGatewayRequestId": context.get("apiGatewayRequestId"),
        "httpMethod": context.get("httpMethod"),
        "routeKey": context.get("routeKey"),
    }


def log_request(name: str, event: dict[str, Any], context: Any = None) -> None:
    request_context = event.get("requestContext") or {}
    http_context = request_context.get("http") or {}
    api_request_id = _safe_identifier(request_context.get("requestId"))
    method = _safe_identifier(http_context.get("method"))
    raw_route_key = event.get("routeKey") or request_context.get("routeKey")
    route_key = (
        _SAFE_ROUTE_KEY.sub("_", raw_route_key)[:128]
        if isinstance(raw_route_key, str)
        else None
    )
    lambda_request_id = _safe_identifier(getattr(context, "aws_request_id", None))
    log_context = {
        "startedAt": time.perf_counter(),
        "operation": name,
        "lambdaRequestId": lambda_request_id,
        "apiGatewayRequestId": api_request_id,
        "httpMethod": method,
        "routeKey": route_key,
    }
    _REQUEST_CONTEXT.set(log_context)
    _emit(
        "INFO",
        "request_started",
        operation=name,
        **_request_fields(log_context),
    )


def log_response(name: str, response: dict[str, Any]) -> dict[str, Any]:
    context = _REQUEST_CONTEXT.get()
    status_code = response.get("statusCode")
    if not isinstance(status_code, int):
        status_code = 200

    fields = _request_fields(context)
    if context:
        fields["durationMs"] = round((time.perf_counter() - context["startedAt"]) * 1000, 2)
    _emit(
        "ERROR" if status_code >= 500 else "INFO",
        "request_completed",
        operation=name,
        statusCode=status_code,
        **fields,
    )
    _REQUEST_CONTEXT.set(None)
    return response


def _service_error_metadata(error: Any) -> tuple[str | None, str | None]:
    response = getattr(error, "response", None)
    if not isinstance(response, dict):
        return None, None
    error_details = response.get("Error") or {}
    metadata = response.get("ResponseMetadata") or {}
    error_code = _safe_identifier(error_details.get("Code"))
    request_id = _safe_identifier(metadata.get("RequestId"))
    return error_code, request_id


def log_error(
    name: str,
    error: Exception,
    dependency: str | None = None,
    dependency_duration_ms: float | None = None,
) -> None:
    context = _REQUEST_CONTEXT.get()
    error_code, service_request_id = _service_error_metadata(error)
    fields = _request_fields(context)
    if context:
        fields["durationMs"] = round((time.perf_counter() - context["startedAt"]) * 1000, 2)
    _emit(
        "WARNING" if error_code in _WARNING_ERROR_CODES else "ERROR",
        "dependency_failed" if dependency else "operation_failed",
        operation=name,
        dependency=_safe_identifier(dependency),
        dependencyDurationMs=dependency_duration_ms,
        errorType=_safe_identifier(type(error).__name__),
        errorCode=error_code,
        serviceRequestId=service_request_id,
        **fields,
    )


def log_external_api(
    name: str,
    status_code: int | None,
    duration_ms: float | None = None,
    error_code: str | None = None,
    dependency: str | None = None,
    not_found_is_success: bool = False,
) -> None:
    context = _REQUEST_CONTEXT.get()
    failed = error_code is not None or (
        status_code is not None and status_code >= 400
    )
    if status_code == 404 and not_found_is_success and error_code in (None, "HTTP_404"):
        failed = False
    _emit(
        "ERROR"
        if status_code is not None and status_code >= 500
        else "WARNING"
        if failed
        else "INFO",
        "dependency_failed" if failed else "dependency_completed",
        operation=name,
        dependency=_safe_identifier(dependency) or _safe_identifier(name.rsplit(".", 1)[-1]),
        dependencyStatusCode=status_code,
        dependencyDurationMs=duration_ms,
        errorCode=_safe_identifier(error_code),
        **_request_fields(context),
    )
