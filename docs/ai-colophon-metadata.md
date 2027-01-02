# AI Colophon Metadata Recognition

When the barcode lookup returns a normal no-result response, the manual registration form can send one selected colophon image to an authenticated backend endpoint. The endpoint calls Amazon Bedrock with the Amazon Nova 2 Lite Converse API and returns candidate metadata. The user reviews and edits the candidates before the existing `POST /books` request is made.

## Request and data flow

- The user selects **AIで候補を読み取る** to start one inference. There is no automatic retry or registration.
- JPEG and PNG are accepted. The existing browser-side image preparation converts HEIC/HEIF to JPEG before the request. The backend validates the MIME type, image signature, Base64, and a 6 MB decoded image limit.
- The browser sends the image in the authenticated `POST /colophon/recognize` request. The Lambda decodes it in memory and sends it directly to Bedrock. The image is not written to S3, DynamoDB, or another application store.
- The recognition Lambda uses the shared structured logging helpers. Logs may include request IDs, operation, duration, response status, Bedrock error code, and service request ID. Never log the image, Base64, prompt, model response, or candidate text. See [Backend logging and observability](observability.md).
- The AI response is validated before returning candidates. A malformed response or inference error leaves the manual form available. Only user-confirmed form values are sent to the existing `POST /books` endpoint. The ISBN scanned by the user remains the ISBN used for registration.
- Candidate publication dates retain their printed precision. A unique date explicitly marked as the first edition is prefilled; reprint dates are not substituted for it. Ambiguous values remain choices or blank values.

## Bedrock configuration and permissions

The CDK stack sets `COLOPHON_AI_MODEL_ID` to `jp.amazon.nova-2-lite-v1:0` by default. The `recognize_colophon` Lambda has a 28 second timeout and a scoped `bedrock:InvokeModel` permission for that inference profile and the Nova 2 Lite foundation model in Tokyo and Osaka. The Japan geo profile's source Region is Tokyo and its destinations are Tokyo and Osaka; it does not mean inference is always processed in Tokyo. Deploy the stack in `ap-northeast-1` to use this profile. If the model ID is changed, update the CDK permission resources for the chosen profile and model in the same change.

The request uses the Converse API with a 20 second SDK read timeout, one SDK attempt, temperature 0, and at most 1,800 output tokens. An inference request can incur Bedrock usage charges. The browser and backend do not retry the inference automatically.

## Data retention before deployment or device testing

The application behavior above only describes application-side storage and logging. It does not establish Amazon Bedrock's retention behavior. Bedrock data retention is configured per AWS Region and can be set at account or project scope; an unconfigured region inherits the model's default. The effective behavior depends on the selected model and account/project configuration.

Codex does not have authorization to inspect the target AWS account. Before deploying this feature or sending a real photo, the AWS account owner must check the effective `bedrock-runtime` data retention setting for the account/project in the invocation Region and confirm the retention requirements for the Nova 2 Lite Japan inference profile. If the policy requires zero retention, confirm that the selected model/profile is available under the `none` mode; do not infer zero retention from the application's lack of storage. Do not send a real photo if the target setting or model requirement is unresolved.

The UI tells the user that the photo is sent to Bedrock, that the application does not store the photo or candidate response, and that AWS-side retention depends on the model and configuration. The device test should only proceed after the account owner has checked that configuration.

## Local and CI verification

Backend tests mock the Bedrock Runtime client. Frontend E2E demo mode returns deterministic candidates in the browser and never calls AWS. Run the repository's normal quality gates; no real Bedrock credentials or photo are required.

After deployment, use an iPhone or Android device to check image selection (including HEIC/HEIF), candidate review and edits, explicit registration, and manual registration after an AI error. Record the account retention check and device results on Issue #19.

## AWS references

- [Amazon Nova 2 Lite model card and Japan geo inference profile](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-lite.html)
- [Amazon Nova Converse API image input examples](https://docs.aws.amazon.com/nova/latest/nova2-userguide/code-library.html)
- [Amazon Bedrock data retention modes and regional configuration](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html)
