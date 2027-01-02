from __future__ import annotations

import base64
import json
from io import BytesIO
from types import SimpleNamespace
from urllib.error import HTTPError, URLError
from unittest.mock import Mock, patch

import pytest
import requests

from conftest import load_handler_module, parse_response
from shared import title_en

lookup_handler = load_handler_module("lookup_book")
sheets_handler = load_handler_module("export_books_to_sheets")
colophon_handler = load_handler_module("recognize_colophon")


class FakeResponse(BytesIO):
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self.close()
        return False


def _service_call(provider: str):
    if provider == "google_books":
        return lookup_handler.fetch_google_books_payload
    if provider == "title_en_google_books":
        return title_en.fetch_google_books_payload
    if provider == "rakuten_books":
        return lookup_handler.fetch_rakuten_books_payload
    if provider == "ndl_search":
        return lookup_handler.fetch_ndl_search_payload
    raise AssertionError(f"Unknown provider: {provider}")


def _provider_module(provider: str):
    return title_en if provider == "title_en_google_books" else lookup_handler


def _prepare_provider(provider: str):
    if provider == "rakuten_books":
        return patch.dict(
            "os.environ",
            {"RAKUTEN_APPLICATION_ID": "app-canary", "RAKUTEN_ACCESS_KEY": "key-canary"},
            clear=False,
        )
    return patch.dict("os.environ", {}, clear=False)


def _invoke_provider(provider: str):
    call = _service_call(provider)
    return call("9780000000000")


@pytest.mark.parametrize(
    ("provider", "response_body"),
    [
        ("google_books", b'{"items":[]}'),
        ("title_en_google_books", b'{"items":[]}'),
        ("rakuten_books", b'{"Items":[]}'),
        ("ndl_search", b"<rss><channel /></rss>"),
    ],
)
def test_book_metadata_dependencies_log_success_duration(
    provider: str, response_body: bytes, capsys: pytest.CaptureFixture[str]
) -> None:
    module = _provider_module(provider)
    operation = {
        "google_books": "lookup_book.google_books",
        "title_en_google_books": "title_en.google_books",
        "rakuten_books": "lookup_book.rakuten_books",
        "ndl_search": "lookup_book.ndl_search",
    }[provider]

    with (
        _prepare_provider(provider),
        patch.object(module.time, "perf_counter", side_effect=[10.0, 10.125]),
        patch.object(module, "urlopen", return_value=FakeResponse(response_body)),
    ):
        _invoke_provider(provider)

    record = json.loads(capsys.readouterr().out)
    assert record["event"] == "dependency_completed"
    assert record["operation"] == operation
    assert record["dependencyDurationMs"] == 125.0
    assert "9780000000000" not in json.dumps(record)
    assert "app-canary" not in json.dumps(record)


@pytest.mark.parametrize(
    ("provider", "error_code"),
    [
        ("google_books", "HTTP_503"),
        ("title_en_google_books", "HTTP_503"),
        ("rakuten_books", "HTTP_503"),
        ("ndl_search", "HTTP_503"),
    ],
)
def test_book_metadata_dependencies_log_http_error_duration_without_details(
    provider: str, error_code: str, capsys: pytest.CaptureFixture[str]
) -> None:
    module = _provider_module(provider)
    upstream_error = HTTPError(
        url="https://service.example/PRIVATE_URL_CANARY",
        code=503,
        msg="PRIVATE_HTTP_MESSAGE_CANARY",
        hdrs=None,
        fp=None,
    )

    with (
        _prepare_provider(provider),
        patch.object(module.time, "perf_counter", side_effect=[20.0, 20.25]),
        patch.object(module, "urlopen", side_effect=upstream_error),
        pytest.raises(HTTPError),
    ):
        _invoke_provider(provider)

    output = capsys.readouterr().out
    record = json.loads(output)
    assert record["event"] == "dependency_failed"
    assert record["dependencyStatusCode"] == 503
    assert record["dependencyDurationMs"] == 250.0
    assert record["errorCode"] == error_code
    assert "PRIVATE_URL_CANARY" not in output
    assert "PRIVATE_HTTP_MESSAGE_CANARY" not in output


@pytest.mark.parametrize(
    "provider", ["google_books", "title_en_google_books", "rakuten_books", "ndl_search"]
)
def test_book_metadata_dependencies_log_connection_error_duration(
    provider: str, capsys: pytest.CaptureFixture[str]
) -> None:
    module = _provider_module(provider)
    call_count = 3 if provider in {"google_books", "title_en_google_books"} else 1
    clock_values = [
        value
        for attempt in range(call_count)
        for value in (30.0 + attempt, 30.01 + attempt)
    ]

    with (
        _prepare_provider(provider),
        patch.object(module.time, "perf_counter", side_effect=clock_values),
        patch.object(module.time, "sleep", return_value=None),
        patch.object(module, "urlopen", side_effect=URLError("PRIVATE_CONNECTION_MESSAGE_CANARY")),
        pytest.raises(URLError),
    ):
        _invoke_provider(provider)

    records = [json.loads(line) for line in capsys.readouterr().out.strip().splitlines()]
    assert len(records) == call_count
    assert all(record["event"] == "dependency_failed" for record in records)
    assert all(record["errorCode"] == "CONNECTION_ERROR" for record in records)
    assert all(record["dependencyDurationMs"] == 10.0 for record in records)
    assert "PRIVATE_CONNECTION_MESSAGE_CANARY" not in json.dumps(records)


@pytest.mark.parametrize(
    ("provider", "event"),
    [
        ("google_books", "dependency_failed"),
        ("title_en_google_books", "dependency_failed"),
        ("rakuten_books", "dependency_completed"),
        ("ndl_search", "dependency_completed"),
    ],
)
def test_book_metadata_dependencies_only_allow_expected_not_found_404(
    provider: str, event: str, capsys: pytest.CaptureFixture[str]
) -> None:
    module = _provider_module(provider)
    operation = {
        "google_books": "lookup_book.google_books",
        "title_en_google_books": "title_en.google_books",
        "rakuten_books": "lookup_book.rakuten_books",
        "ndl_search": "lookup_book.ndl_search",
    }[provider]
    not_found = HTTPError(
        url="https://service.example/PRIVATE_404_URL_CANARY",
        code=404,
        msg="PRIVATE_404_MESSAGE_CANARY",
        hdrs=None,
        fp=None,
    )

    with (
        _prepare_provider(provider),
        patch.object(module.time, "perf_counter", side_effect=[35.0, 35.123]),
        patch.object(module, "urlopen", side_effect=not_found),
    ):
        if event == "dependency_failed":
            with pytest.raises(HTTPError):
                _invoke_provider(provider)
        else:
            result = _invoke_provider(provider)
            assert result == ({} if provider == "rakuten_books" else b"<rss><channel /></rss>")

    output = capsys.readouterr().out
    record = json.loads(output)
    assert record["event"] == event
    assert record["operation"] == operation
    assert record["dependencyStatusCode"] == 404
    assert record["errorCode"] == "HTTP_404"
    assert record["dependencyDurationMs"] == 123.0
    assert "PRIVATE_404_URL_CANARY" not in output
    assert "PRIVATE_404_MESSAGE_CANARY" not in output


def test_ndl_invalid_xml_is_a_dependency_failure_with_duration(capsys: pytest.CaptureFixture[str]) -> None:
    with (
        patch.object(lookup_handler.time, "perf_counter", side_effect=[36.0, 36.321]),
        patch.object(
            lookup_handler,
            "urlopen",
            return_value=FakeResponse(b"<rss><channel><item>NDL_PRIVATE_BODY_CANARY"),
        ),
        pytest.raises(ValueError, match="malformed XML"),
    ):
        lookup_handler.fetch_ndl_search_payload("9780000000000")

    output = capsys.readouterr().out
    record = json.loads(output)
    assert record["event"] == "dependency_failed"
    assert record["dependency"] == "ndl_search"
    assert record["dependencyStatusCode"] == 200
    assert record["errorCode"] == "INVALID_RESPONSE"
    assert record["dependencyDurationMs"] == 321.0
    assert "NDL_PRIVATE_BODY_CANARY" not in output
    assert "9780000000000" not in output


@pytest.mark.parametrize("mode", ["success", "http_error", "not_found", "connection_error"])
def test_google_sheets_dependency_logs_duration_without_request_or_response_data(
    mode: str, capsys: pytest.CaptureFixture[str]
) -> None:
    response = Mock()
    response.status_code = 500 if mode == "http_error" else 404 if mode == "not_found" else 200
    response.json.return_value = {"private": "SHEET_RESPONSE_CANARY"}
    response.text = "SHEET_BODY_CANARY"
    response.raise_for_status.side_effect = (
        requests.HTTPError("SHEET_EXCEPTION_MESSAGE_CANARY")
        if mode in {"http_error", "not_found"}
        else None
    )
    post_effect = None
    if mode == "connection_error":
        post_effect = requests.ConnectionError("SHEET_CONNECTION_MESSAGE_CANARY")

    def invoke_google_sheets() -> dict[str, object]:
        return sheets_handler.post_google_api(
            "google_sheets_batch_update",
            "https://sheets.example/PRIVATE_URL_CANARY",
            "TOKEN_CANARY",
            {"x": "REQUEST_CANARY"},
        )

    with (
        patch.object(sheets_handler.time, "perf_counter", side_effect=[40.0, 40.321]),
        patch.object(
            sheets_handler.requests,
            "post",
            side_effect=post_effect,
            return_value=response,
        ),
    ):
        if mode == "connection_error":
            with pytest.raises(requests.ConnectionError):
                invoke_google_sheets()
        elif mode in {"http_error", "not_found"}:
            with pytest.raises(requests.HTTPError):
                invoke_google_sheets()
        else:
            invoke_google_sheets()

    output = capsys.readouterr().out
    record = json.loads(output)
    assert record["dependencyDurationMs"] == 321.0
    assert record["dependency"] == "google_sheets"
    assert record["event"] == (
        "dependency_failed" if mode != "success" else "dependency_completed"
    )
    if mode in {"http_error", "not_found"}:
        status_code = 404 if mode == "not_found" else 500
        assert record["dependencyStatusCode"] == status_code
        assert record["errorCode"] == f"HTTP_{status_code}"
    if mode == "connection_error":
        assert record["errorCode"] == "CONNECTION_ERROR"
    for sensitive in (
        "PRIVATE_URL_CANARY",
        "TOKEN_CANARY",
        "REQUEST_CANARY",
        "SHEET_RESPONSE_CANARY",
        "SHEET_BODY_CANARY",
        "SHEET_EXCEPTION_MESSAGE_CANARY",
        "SHEET_CONNECTION_MESSAGE_CANARY",
    ):
        assert sensitive not in output


@pytest.mark.parametrize("mode", ["success", "failure"])
def test_aws_translate_logs_dependency_duration_without_title_or_exception_text(
    mode: str, capsys: pytest.CaptureFixture[str]
) -> None:
    client = Mock()
    if mode == "success":
        client.translate_text.return_value = {"TranslatedText": "TRANSLATED_TITLE_CANARY"}
    else:
        client.translate_text.side_effect = RuntimeError("TRANSLATE_PRIVATE_MESSAGE_CANARY")

    with (
        patch.object(title_en.time, "perf_counter", side_effect=[45.0, 45.678]),
        patch.object(title_en.boto3, "client", return_value=client),
    ):
        if mode == "failure":
            with pytest.raises(RuntimeError):
                title_en.translate_title_to_english("秘密のSOURCE_TITLE_CANARY")
        else:
            assert (
                title_en.translate_title_to_english("秘密のSOURCE_TITLE_CANARY")
                == "TRANSLATED_TITLE_CANARY"
            )

    output = capsys.readouterr().out
    record = json.loads(output)
    assert record["dependency"] == "translate"
    assert record["dependencyDurationMs"] == 678.0
    assert record["event"] == ("dependency_failed" if mode == "failure" else "dependency_completed")
    assert "SOURCE_TITLE_CANARY" not in output
    assert "TRANSLATED_TITLE_CANARY" not in output
    assert "TRANSLATE_PRIVATE_MESSAGE_CANARY" not in output


@pytest.mark.parametrize("mode", ["success", "failure"])
def test_bedrock_converse_logs_dependency_duration_without_image_or_model_content(
    mode: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    client = Mock()
    if mode == "success":
        client.converse.return_value = {
            "output": {
                "message": {
                    "content": [
                        {
                            "text": json.dumps(
                                {
                                    "titleCandidates": ["MODEL_CANDIDATE_CANARY"],
                                    "authorCandidates": [],
                                    "publisherCandidates": [],
                                    "isbnCandidates": [],
                                    "publishedDateCandidates": [],
                                }
                            )
                        }
                    ]
                }
            }
        }
    else:
        from botocore.exceptions import ClientError

        client.converse.side_effect = ClientError(
            {
                "Error": {
                    "Code": "AccessDeniedException",
                    "Message": "BEDROCK_PRIVATE_MESSAGE_CANARY",
                },
                "ResponseMetadata": {"RequestId": "bedrock-request-canary"},
            },
            "Converse",
        )

    clock = Mock(side_effect=[50.0, 50.456])
    monkeypatch.setattr(colophon_handler, "time", SimpleNamespace(perf_counter=clock))
    monkeypatch.setattr(colophon_handler, "get_bedrock_runtime_client", lambda: client)

    event = {
        "requestContext": {"authorizer": {"jwt": {"claims": {"sub": "user-123"}}}},
        "body": {
            "mimeType": "image/png",
            "imageBase64": base64.b64encode(b"\x89PNG\r\n\x1a\nminimal-test-image").decode("ascii"),
        },
    }
    status_code, _ = parse_response(colophon_handler.handler(event, None))

    assert status_code == (200 if mode == "success" else 502)
    output = capsys.readouterr().out
    records = [json.loads(line) for line in output.strip().splitlines()]
    dependency = next(
        record for record in records if record.get("dependency") == "bedrock"
    )
    assert dependency["dependencyDurationMs"] == 456.0
    assert "MODEL_CANDIDATE_CANARY" not in output
    assert "BEDROCK_PRIVATE_MESSAGE_CANARY" not in output
    assert "imageBase64" not in output
    assert colophon_handler.PROMPT not in output
