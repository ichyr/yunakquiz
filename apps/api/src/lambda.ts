import awsLambdaFastify from '@fastify/aws-lambda';
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
  Context,
} from 'aws-lambda';
import { buildAppFromEnv, type AppOverrides } from './config.ts';

/**
 * TRUST_PROXY default: one hop. Behind CloudFront the function URL's caller is the edge, and
 * the forwarded header it sets holds the client address (UNVERIFIED against a deployed
 * stack; set TRUST_PROXY to correct it without a code change, see ADR 0011).
 */
const LAMBDA_TRUST_PROXY = '1';

/**
 * Lambda entry point for function-URL events (payload format 2.0). Builds the app on the
 * first invocation, so a configuration error fails the request, not the module import,
 * and the app is reused while the instance stays warm. `overrides` is for tests.
 */
export type LambdaHandler = (
  event: APIGatewayProxyEventV2,
  context: Context,
) => Promise<APIGatewayProxyStructuredResultV2>;

export function createHandler(overrides: AppOverrides = {}): LambdaHandler {
  let ready: ReturnType<typeof awsLambdaFastify> | undefined;
  const init = () => {
    const { app } = buildAppFromEnv({ defaultTrustProxy: LAMBDA_TRUST_PROXY, overrides });
    // The adapter decorates the app, so it must wrap it before the app starts.
    return awsLambdaFastify(app);
  };
  return (event, context) => {
    ready ??= init();
    // The adapter's overloads type this as the callback form; at runtime it returns a promise.
    const call = ready as unknown as LambdaHandler;
    return call(event, context);
  };
}

export const handler = createHandler();
