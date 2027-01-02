# Backend logging and observability

## Destinations and retention

- Lambda application events are written to standard output and collected by CloudWatch Logs.
- API Gateway HTTP API access events are written to a dedicated CloudWatch Logs group.
- Lambda and API Gateway log groups retain events for 30 days.
- Lambda platform records such as `START`, `END`, and `REPORT` remain AWS-managed runtime records. Application events are separate JSON lines.

## Application event format

Each application event is one JSON object on one line. The shared logging helper emits:

- `timestamp`: UTC timestamp
- `level`: `INFO` for request lifecycle and normal dependency outcomes, `WARNING` for non-5xx dependency failures and retryable Bedrock throttling/quota errors, and `ERROR` for HTTP 5xx, unexpected dependency errors, and internal operation failures
- `event`: `request_started`, `request_completed`, `operation_failed`, `dependency_completed`, or `dependency_failed`
- `operation`: stable Lambda operation or dependency operation name
- `lambdaRequestId` and `apiGatewayRequestId` when available
- `httpMethod` and configured `routeKey` when available; concrete path and query values are omitted
- `statusCode` and `durationMs` for completed Lambda requests
- `dependencyStatusCode` and `dependencyDurationMs` for each outbound service call, separate from the full Lambda `durationMs`
- `errorType`, `errorCode`, and `serviceRequestId` when relevant

Outbound calls to Google Books, Rakuten Books, NDL Search, Google Sheets, Bedrock Converse, and AWS Translate record their own elapsed time. Retried HTTP calls produce one dependency event per attempt. A connection failure records `dependencyDurationMs` and a safe error code even when no HTTP status is available. An HTTP 404 is a dependency failure by default; a call site may explicitly mark it as a normal no-result response.

The logger selects fields explicitly. It does not serialize request events, response objects, exception messages, or external service payloads.

## Data that must not be logged

Do not log request or response bodies, authorization headers or tokens, user IDs, ISBNs or other concrete path/query values, book or category content, complete external service URLs, external response bodies, or exception messages.

For colophon recognition, never log the selected photo, its Base64 representation, the prompt, the model response, or candidate metadata. Bedrock errors may log the exception class, service error code, and AWS request ID because these fields help diagnose invocation failures without recording image content.

## CloudWatch Logs Insights

Use the API Gateway request ID to join an API access event with the matching Lambda application events. For example, replace the request ID below with the value from the access log:

```sql
fields @timestamp, level, event, operation, statusCode, errorType, errorCode, serviceRequestId, durationMs
| filter apiGatewayRequestId = "REQUEST_ID"
| sort @timestamp asc
```

To find failed operations in a Lambda log group:

```sql
fields @timestamp, level, event, operation, apiGatewayRequestId, errorType, errorCode, serviceRequestId
| filter level = "ERROR"
| sort @timestamp desc
```

API Gateway access events intentionally include only the request ID, route key, status, integration status and latency, and response length. They omit request path values, query strings, source IP addresses, authorization data, and body content.
