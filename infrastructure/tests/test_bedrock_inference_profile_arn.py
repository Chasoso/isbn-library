from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from aws_cdk import App, Environment
from aws_cdk.assertions import Match, Template

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from isbn_library_stack import IsbnLibraryStack


class BedrockInferenceProfileArnTest(unittest.TestCase):
    def test_inference_profile_policy_includes_stack_account(self) -> None:
        account_id = "111122223333"
        model_id = "jp.amazon.nova-2-lite-v1:0"
        app = App()
        with patch.dict(os.environ, {"COLOPHON_AI_MODEL_ID": model_id}):
            stack = IsbnLibraryStack(
                app,
                "BedrockInferenceProfileArnTestStack",
                env=Environment(account=account_id, region="ap-northeast-1"),
            )
        template = Template.from_stack(stack)

        template.has_resource_properties(
            "AWS::IAM::Policy",
            Match.object_like(
                {
                    "PolicyDocument": Match.object_like(
                        {
                            "Statement": Match.array_with(
                                [
                                    Match.object_like(
                                        {
                                            "Action": "bedrock:InvokeModel",
                                            "Resource": Match.array_with(
                                                [
                                                    f"arn:aws:bedrock:ap-northeast-1:{account_id}:inference-profile/{model_id}",
                                                    "arn:aws:bedrock:ap-northeast-1::foundation-model/amazon.nova-2-lite-v1:0",
                                                    "arn:aws:bedrock:ap-northeast-3::foundation-model/amazon.nova-2-lite-v1:0",
                                                ]
                                            ),
                                        }
                                    )
                                ]
                            )
                        }
                    )
                }
            ),
        )


if __name__ == "__main__":
    unittest.main()
