from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from aws_cdk import App, Environment
from aws_cdk import aws_apigatewayv2 as apigatewayv2
from aws_cdk.assertions import Match, Template

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from isbn_library_stack import IsbnLibraryStack


class LoggingConfigurationTest(unittest.TestCase):
    def test_lambda_and_api_logs_are_retained_for_one_month(self) -> None:
        app = App()
        with patch.dict(os.environ, {}, clear=False):
            stack = IsbnLibraryStack(
                app,
                "LoggingConfigurationTestStack",
                env=Environment(account="111122223333", region="ap-northeast-1"),
            )
        template = Template.from_stack(stack)

        retention_resources = template.find_resources("Custom::LogRetention")
        self.assertEqual(len(retention_resources), 12)
        self.assertTrue(
            all(
                resource.get("Properties", {}).get("RetentionInDays") == 30
                for resource in retention_resources.values()
            )
        )
        template.has_resource_properties(
            "AWS::Logs::LogGroup",
            {"RetentionInDays": 30},
        )

    def test_http_api_access_log_omits_path_and_body_fields(self) -> None:
        app = App()
        stack = IsbnLibraryStack(
            app,
            "LoggingConfigurationAccessLogTestStack",
            env=Environment(account="111122223333", region="ap-northeast-1"),
        )
        template = Template.from_stack(stack)
        http_api = stack.node.try_find_child("BooksHttpApi")
        self.assertIsNotNone(http_api)
        default_stage = http_api.default_stage
        self.assertIsNotNone(default_stage)
        default_stage_resource = default_stage.node.default_child
        self.assertIsInstance(default_stage_resource, apigatewayv2.CfnStage)

        stage_resources = template.find_resources("AWS::ApiGatewayV2::Stage")
        self.assertEqual(
            set(stage_resources),
            {stack.get_logical_id(default_stage_resource)},
        )

        template.has_resource_properties(
            "AWS::ApiGatewayV2::Stage",
            Match.object_like(
                {
                    "StageName": "$default",
                    "AutoDeploy": True,
                    "AccessLogSettings": Match.object_like(
                        {
                            "DestinationArn": Match.any_value(),
                            "Format": Match.string_like_regexp(
                                r'"requestId":"\$context\.requestId".*'
                                r'"routeKey":"\$context\.routeKey".*'
                                r'"integrationLatency":"\$context\.integrationLatency"'
                            ),
                        }
                    ),
                }
            ),
        )


if __name__ == "__main__":
    unittest.main()
