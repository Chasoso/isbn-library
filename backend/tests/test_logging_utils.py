from __future__ import annotations

import json
from types import SimpleNamespace

from botocore.exceptions import ClientError

from shared.logging_utils import log_error, log_external_api, log_request, log_response


def test_request_and_response_logs_are_structured_and_exclude_request_data(capsys) -> None:
    event = {
        "routeKey": "POST /colophon/recognize",
        "requestContext": {
            "requestId": "api-request-123",
            "http": {"method": "POST", "path": "/colophon/recognize"},
        },
        "pathParameters": {"isbn": "ISBN_CANARY_9780000000000"},
        "queryStringParameters": {"q": "QUERY_CANARY"},
        "headers": {"authorization": "TOKEN_CANARY"},
        "body": '{"imageBase64":"IMAGE_CANARY","title":"TITLE_CANARY"}',
    }
    context = SimpleNamespace(aws_request_id="lambda-request-456")

    log_request("recognize_colophon", event, context)
    response = {
        "statusCode": 502,
        "headers": {"Content-Type": "application/json"},
        "body": '{"message":"RESPONSE_CANARY"}',
    }
    assert log_response("recognize_colophon", response) is response

    lines = capsys.readouterr().out.strip().splitlines()
    records = [json.loads(line) for line in lines]
    assert [record["event"] for record in records] == [
        "request_started",
        "request_completed",
    ]
    assert records[0]["lambdaRequestId"] == "lambda-request-456"
    assert records[0]["apiGatewayRequestId"] == "api-request-123"
    assert records[0]["routeKey"] == "POST /colophon/recognize"
    assert records[1]["statusCode"] == 502
    assert isinstance(records[1]["durationMs"], float)
    assert "body" not in records[0]
    assert "userId" not in records[0]
    assert not any(
        canary in capsys_output
        for canary in (
            "ISBN_CANARY",
            "QUERY_CANARY",
            "TOKEN_CANARY",
            "IMAGE_CANARY",
            "TITLE_CANARY",
            "RESPONSE_CANARY",
        )
        for capsys_output in lines
    )


def test_error_log_keeps_service_code_and_request_id_but_not_message(capsys) -> None:
    error = ClientError(
        {
            "Error": {
                "Code": "AccessDeniedException",
                "Message": "PRIVATE_EXCEPTION_MESSAGE_CANARY",
            },
            "ResponseMetadata": {"RequestId": "bedrock-request-789"},
        },
        "Converse",
    )

    log_request(
        "recognize_colophon",
        {"requestContext": {"requestId": "api-request-123"}},
        SimpleNamespace(aws_request_id="lambda-request-456"),
    )
    log_error(
        "recognize_colophon",
        error,
        dependency="bedrock",
        dependency_duration_ms=37.5,
    )

    records = [json.loads(line) for line in capsys.readouterr().out.strip().splitlines()]
    error_record = records[-1]
    assert error_record["event"] == "dependency_failed"
    assert error_record["dependency"] == "bedrock"
    assert error_record["errorType"] == "ClientError"
    assert error_record["errorCode"] == "AccessDeniedException"
    assert error_record["serviceRequestId"] == "bedrock-request-789"
    assert error_record["dependencyDurationMs"] == 37.5
    assert "PRIVATE_EXCEPTION_MESSAGE_CANARY" not in json.dumps(records)
    log_response("recognize_colophon", {"statusCode": 502})


def test_external_api_log_does_not_accept_or_emit_payloads(capsys) -> None:
    log_external_api(
        "lookup_book.google_books",
        429,
        duration_ms=82.5,
        error_code="HTTP_429",
    )

    record = json.loads(capsys.readouterr().out)
    assert record["event"] == "dependency_failed"
    assert record["dependency"] == "google_books"
    assert record["dependencyStatusCode"] == 429
    assert record["errorCode"] == "HTTP_429"
    assert record["dependencyDurationMs"] == 82.5


def test_external_api_not_found_is_a_completed_call_and_keeps_duration(capsys) -> None:
    log_request(
        "lookup_book",
        {
            "routeKey": "GET /lookup/{isbn}",
            "requestContext": {
                "requestId": "api-request-404",
                "http": {"method": "GET"},
            },
        },
        SimpleNamespace(aws_request_id="lambda-request-404"),
    )
    log_external_api(
        "lookup_book.rakuten_books",
        404,
        duration_ms=18.75,
        error_code="HTTP_404",
        not_found_is_success=True,
    )
    log_response("lookup_book", {"statusCode": 404})

    records = [json.loads(line) for line in capsys.readouterr().out.strip().splitlines()]
    record = records[1]
    assert record["event"] == "dependency_completed"
    assert record["level"] == "INFO"
    assert record["dependencyStatusCode"] == 404
    assert record["dependencyDurationMs"] == 18.75
    assert record["apiGatewayRequestId"] == "api-request-404"
    assert record["lambdaRequestId"] == "lambda-request-404"


def test_external_api_404_is_a_failure_without_explicit_not_found_policy(capsys) -> None:
    log_external_api(
        "export_books_to_sheets.google_sheets_batch_update",
        404,
        duration_ms=25.5,
        error_code="HTTP_404",
        dependency="google_sheets",
    )

    record = json.loads(capsys.readouterr().out)
    assert record["event"] == "dependency_failed"
    assert record["level"] == "WARNING"
    assert record["dependency"] == "google_sheets"
    assert record["dependencyStatusCode"] == 404
    assert record["dependencyDurationMs"] == 25.5
