from __future__ import annotations

import base64
import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock

import pytest
from botocore.exceptions import BotoCoreError, ClientError

from conftest import load_handler_module, parse_response

recognize_colophon_handler = load_handler_module("recognize_colophon")

PNG_BYTES = b"\x89PNG\r\n\x1a\nminimal-test-image"
JPEG_BYTES = b"\xff\xd8\xffminimal-test-image"


def event_with_image(image: bytes = PNG_BYTES, mime_type: str = "image/png") -> dict[str, Any]:
    return {
        "requestContext": {"authorizer": {"jwt": {"claims": {"sub": "user-123"}}}},
        "body": {
            "mimeType": mime_type,
            "imageBase64": base64.b64encode(image).decode("ascii"),
        },
    }


def model_response(text: str) -> dict[str, Any]:
    return {"output": {"message": {"content": [{"text": text}]}}}


def test_recognize_colophon_returns_validated_candidates_and_prioritizes_first_edition(
    monkeypatch: Any, capsys: Any
) -> None:
    client = Mock()
    client.converse.return_value = model_response(
        json.dumps(
            {
                "titleCandidates": ["哲学の使い方", "別候補"],
                "authorCandidates": ["鷲田清一"],
                "publisherCandidates": ["岩波書店"],
                "isbnCandidates": ["978-4-00-431500-1"],
                "publishedDateCandidates": [
                    {"date": "2014年9月19日", "edition": "first"},
                    {"date": "2025年1月15日", "edition": "reprint"},
                ],
            },
            ensure_ascii=False,
        )
    )
    monkeypatch.setattr(recognize_colophon_handler, "get_bedrock_runtime_client", lambda: client)
    monkeypatch.setenv("COLOPHON_AI_MODEL_ID", "jp.amazon.nova-2-lite-v1:0")

    status_code, body = parse_response(recognize_colophon_handler.handler(event_with_image(), None))

    assert status_code == 200
    assert body["titleCandidates"] == ["哲学の使い方", "別候補"]
    assert body["publishedDate"] == "2014年9月19日"
    assert body["publishedDateCandidates"][1] == {"date": "2025年1月15日", "edition": "reprint"}
    client.converse.assert_called_once()
    request = client.converse.call_args.kwargs
    assert request["modelId"] == "jp.amazon.nova-2-lite-v1:0"
    assert request["messages"][0]["content"][0]["image"]["source"]["bytes"] == PNG_BYTES
    output = capsys.readouterr().out
    records = [json.loads(line) for line in output.strip().splitlines()]
    assert [record["event"] for record in records] == [
        "request_started",
        "dependency_completed",
        "request_completed",
    ]
    assert records[-1]["statusCode"] == 200
    assert "imageBase64" not in output
    assert "titleCandidates" not in output
    assert base64.b64encode(PNG_BYTES).decode("ascii") not in output


def test_recognize_colophon_keeps_ambiguous_and_empty_candidates_unresolved(monkeypatch: Any) -> None:
    client = Mock()
    client.converse.return_value = model_response(
        json.dumps(
            {
                "titleCandidates": ["候補A", "候補B"],
                "authorCandidates": [],
                "publisherCandidates": ["出版社A", "出版社B"],
                "isbnCandidates": [],
                "publishedDateCandidates": [
                    {"date": "2020年4月", "edition": "unknown"},
                    {"date": "2021年4月", "edition": "reprint"},
                ],
            },
            ensure_ascii=False,
        )
    )
    monkeypatch.setattr(recognize_colophon_handler, "get_bedrock_runtime_client", lambda: client)

    status_code, body = parse_response(recognize_colophon_handler.handler(event_with_image(), None))

    assert status_code == 200
    assert body["titleCandidates"] == ["候補A", "候補B"]
    assert body["authorCandidates"] == []
    assert body["publishedDate"] == ""


def test_recognize_colophon_accepts_empty_valid_model_result(monkeypatch: Any) -> None:
    client = Mock()
    client.converse.return_value = model_response(
        '{"titleCandidates":[],"authorCandidates":[],"publisherCandidates":[],"isbnCandidates":[],"publishedDateCandidates":[]}'
    )
    monkeypatch.setattr(recognize_colophon_handler, "get_bedrock_runtime_client", lambda: client)

    status_code, body = parse_response(recognize_colophon_handler.handler(event_with_image(), None))

    assert status_code == 200
    assert body["titleCandidates"] == []
    assert body["publishedDate"] == ""


def test_recognize_colophon_rejects_invalid_model_json(monkeypatch: Any) -> None:
    client = Mock()
    client.converse.return_value = model_response("not json")
    monkeypatch.setattr(recognize_colophon_handler, "get_bedrock_runtime_client", lambda: client)

    status_code, body = parse_response(recognize_colophon_handler.handler(event_with_image(), None))

    assert status_code == 502
    assert body == {"message": "AI response could not be validated"}


def test_recognize_colophon_rejects_invalid_model_schema(monkeypatch: Any) -> None:
    client = Mock()
    client.converse.return_value = model_response(
        '{"titleCandidates":"one title","authorCandidates":[],"publisherCandidates":[],"isbnCandidates":[],"publishedDateCandidates":[]}'
    )
    monkeypatch.setattr(recognize_colophon_handler, "get_bedrock_runtime_client", lambda: client)

    status_code, _ = parse_response(recognize_colophon_handler.handler(event_with_image(), None))

    assert status_code == 502


def test_recognize_colophon_returns_manual_fallback_on_timeout(monkeypatch: Any) -> None:
    client = Mock()
    client.converse.side_effect = TimeoutError("private timeout detail")
    monkeypatch.setattr(recognize_colophon_handler, "get_bedrock_runtime_client", lambda: client)

    status_code, body = parse_response(recognize_colophon_handler.handler(event_with_image(), None))

    assert status_code == 502
    assert body == {"message": "AI recognition failed"}


def test_recognize_colophon_returns_unavailable_for_bedrock_throttle(
    monkeypatch: Any, capsys: Any
) -> None:
    client = Mock()
    client.converse.side_effect = ClientError(
        {"Error": {"Code": "ThrottlingException", "Message": "private detail"}},
        "Converse",
    )
    monkeypatch.setattr(recognize_colophon_handler, "get_bedrock_runtime_client", lambda: client)

    status_code, body = parse_response(recognize_colophon_handler.handler(event_with_image(), None))

    assert status_code == 503
    assert body == {"message": "AI recognition is temporarily unavailable"}
    output = capsys.readouterr().out
    records = [json.loads(line) for line in output.strip().splitlines()]
    error_record = next(record for record in records if record["event"] == "dependency_failed")
    assert error_record["level"] == "WARNING"
    assert error_record["errorCode"] == "ThrottlingException"
    assert "private detail" not in output


def test_recognize_colophon_rejects_unsupported_or_mismatched_image_format() -> None:
    status_code, body = parse_response(
        recognize_colophon_handler.handler(event_with_image(JPEG_BYTES, "image/png"), None)
    )

    assert status_code == 415
    assert body == {"message": "Use a JPEG or PNG image"}


def test_recognize_colophon_rejects_oversized_image_before_bedrock() -> None:
    event = {
        "requestContext": {"authorizer": {"jwt": {"claims": {"sub": "user-123"}}}},
        "body": {"mimeType": "image/png", "imageBase64": "A" * (recognize_colophon_handler.MAX_BASE64_LENGTH + 4)},
    }

    status_code, body = parse_response(recognize_colophon_handler.handler(event, None))

    assert status_code == 413
    assert body == {"message": "Image exceeds the 6 MB limit"}


def test_recognize_colophon_requires_authentication() -> None:
    status_code, body = parse_response(
        recognize_colophon_handler.handler({"body": "{}"}, None)
    )

    assert status_code == 401
    assert body == {"message": "Authentication required"}


@pytest.mark.parametrize(
    "payload",
    [
        None,
        "not an object",
        {},
        {"mimeType": "image/png", "imageBase64": 3},
        {"mimeType": "image/png", "imageBase64": "not base64!"},
        {"mimeType": "image/png", "imageBase64": ""},
    ],
)
def test_decode_image_rejects_invalid_payloads(payload: Any) -> None:
    with pytest.raises(ValueError):
        recognize_colophon_handler.decode_image(payload)


def test_decode_image_accepts_jpeg() -> None:
    image, image_format = recognize_colophon_handler.decode_image(
        {"mimeType": "image/jpeg", "imageBase64": base64.b64encode(JPEG_BYTES).decode("ascii")}
    )

    assert image == JPEG_BYTES
    assert image_format == "jpeg"


def test_decode_image_rejects_decoded_image_over_limit() -> None:
    image = b"\x89PNG\r\n\x1a\n" + b"x" * recognize_colophon_handler.MAX_IMAGE_BYTES

    with pytest.raises(OverflowError):
        recognize_colophon_handler.decode_image(
            {"mimeType": "image/png", "imageBase64": base64.b64encode(image).decode("ascii")}
        )


def test_candidate_strings_trims_deduplicates_and_omits_empty_values() -> None:
    assert recognize_colophon_handler._candidate_strings(
        [" title ", "title", "  "], "titleCandidates"
    ) == ["title"]
    assert recognize_colophon_handler._candidate_strings(None, "titleCandidates") == []


@pytest.mark.parametrize(
    "candidate",
    [3, "x" * 301, "invalid\nvalue"],
)
def test_candidate_strings_rejects_invalid_values(candidate: Any) -> None:
    with pytest.raises(recognize_colophon_handler.InvalidModelResponse):
        recognize_colophon_handler._candidate_strings([candidate], "titleCandidates")


@pytest.mark.parametrize(
    "text",
    [
        "[]",
        '{"publishedDateCandidates":["not an object"]}',
        '{"publishedDateCandidates":[{"date":12,"edition":"first"}]}',
        '{"publishedDateCandidates":[{"date":"2024","edition":"later"}]}',
        '{"titleCandidates":["' + ("x" * 301) + '"]}',
    ],
)
def test_validate_model_json_rejects_invalid_schema(text: str) -> None:
    with pytest.raises(recognize_colophon_handler.InvalidModelResponse):
        recognize_colophon_handler.validate_model_json(text)


@pytest.mark.parametrize(
    "response",
    [{}, {"output": {"message": {"content": "invalid"}}}, {"output": {"message": {"content": []}}}],
)
def test_extract_response_text_rejects_missing_or_invalid_text(response: dict[str, Any]) -> None:
    with pytest.raises(recognize_colophon_handler.InvalidModelResponse):
        recognize_colophon_handler.extract_response_text(response)


def test_parse_request_body_decodes_api_gateway_base64_body() -> None:
    body = json.dumps({"mimeType": "image/png", "imageBase64": "image"})
    event = {"body": base64.b64encode(body.encode("utf-8")).decode("ascii"), "isBase64Encoded": True}

    assert recognize_colophon_handler._parse_request_body(event) == {
        "mimeType": "image/png",
        "imageBase64": "image",
    }


def test_recognize_colophon_logs_safe_bedrock_error_metadata(monkeypatch: Any, capsys: Any) -> None:
    client = Mock()
    client.converse.side_effect = ClientError(
        {
            "Error": {"Code": "AccessDeniedException", "Message": "private detail"},
            "ResponseMetadata": {"RequestId": "bedrock-request-789"},
        },
        "Converse",
    )
    monkeypatch.setattr(recognize_colophon_handler, "get_bedrock_runtime_client", lambda: client)

    event = event_with_image()
    event["requestContext"]["requestId"] = "api-request-123"
    status_code, body = parse_response(
        recognize_colophon_handler.handler(
            event,
            SimpleNamespace(aws_request_id="lambda-request-456"),
        )
    )

    assert status_code == 502
    assert body == {"message": "AI recognition failed"}
    output = capsys.readouterr().out
    records = [json.loads(line) for line in output.strip().splitlines()]
    error_record = next(record for record in records if record["event"] == "dependency_failed")
    assert error_record["operation"] == "recognize_colophon.converse"
    assert error_record["dependency"] == "bedrock"
    assert error_record["errorCode"] == "AccessDeniedException"
    assert error_record["serviceRequestId"] == "bedrock-request-789"
    assert error_record["lambdaRequestId"] == "lambda-request-456"
    assert error_record["apiGatewayRequestId"] == "api-request-123"
    assert "private detail" not in output


def test_recognize_colophon_returns_generic_error_for_unexpected_failure(monkeypatch: Any) -> None:
    client = Mock()
    client.converse.side_effect = RuntimeError("private details")
    monkeypatch.setattr(recognize_colophon_handler, "get_bedrock_runtime_client", lambda: client)

    status_code, body = parse_response(recognize_colophon_handler.handler(event_with_image(), None))

    assert status_code == 502
    assert body == {"message": "AI recognition failed"}


def test_recognize_colophon_returns_generic_error_for_botocore_timeout(monkeypatch: Any) -> None:
    client = Mock()
    client.converse.side_effect = BotoCoreError(error_msg="private details")
    monkeypatch.setattr(recognize_colophon_handler, "get_bedrock_runtime_client", lambda: client)

    status_code, body = parse_response(recognize_colophon_handler.handler(event_with_image(), None))

    assert status_code == 502
    assert body == {"message": "AI recognition failed"}
