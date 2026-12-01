import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type pg from 'pg';
import type { Server as SocketIOServer } from 'socket.io';
import {
  AppError,
  ErrorCode,
  isMaintenanceBlockedRequest,
  reportSentryException,
  resolveDirectDatabaseUrl,
  resolveTrustProxy,
  toProblemDetails,
  uuidv7,
  type ApiEnv,
} from '@tableflow/shared';
import { createPgPool } from '@tableflow/db';
import { createEmailProvider, type EmailProvider } from '@tableflow/email';
import { createPaymentProviderRegistry, type PaymentProviderRegistry } from '@tableflow/payments';
import { isAllowedCorsOrigin } from './lib/cors.js';
import { createLogger } from './lib/logger.js';
import { MetricsRegistry } from './lib/metrics.js';
import type { PrinterAdapter } from './lib/printer.js';
import { NoopPushTransport, type PushTransport, VapidFetchPushTransport } from './lib/push.js';
import { RateLimiter } from './lib/rate-limit.js';
import { RedisManager } from './lib/redis.js';
import {
  enterTraceContext,
  exportOtlpSpanIfConfigured,
  formatTraceparent,
  getActiveTraceContext,
  parseOrCreateTraceContext,
} from './lib/tracing.js';
import { registerAuthHooks, type RouteAuthRecord } from './plugins/auth.js';
import { registerIdempotencyHooks } from './plugins/idempotency.js';
import { createRealtimeGateway } from './realtime/gateway.js';
import { GamePresenceSweeper } from './realtime/game-presence.js';
import { OutboxPublisher } from './realtime/outbox-publisher.js';
import { registerAdminAuditRoutes } from './routes/admin-audit.js';
import { registerAdminCatalogRoutes } from './routes/admin-catalog.js';
import { registerAdminFloorRoutes } from './routes/admin-floor.js';
import { registerAdminOpsRoutes } from './routes/admin-ops.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerBillingRoutes } from './routes/billing.js';
import { registerDeviceRoutes } from './routes/devices.js';
import { registerEngagementRoutes } from './routes/engagement.js';
import { registerGuestOrderingRoutes } from './routes/guest-ordering.js';
import { registerGuestPrivacyRoutes } from './routes/guest-privacy.js';
import { registerGuestSessionRoutes } from './routes/guest-sessions.js';
import { registerKdsRoutes } from './routes/kds.js';
import { registerOpsRoutes } from './routes/ops.js';
import { registerPublicCatalogRoutes } from './routes/public-catalog.js';
import { registerPushRoutes } from './routes/push.js';
import { registerReceiptsReviewRoutes } from './routes/receipts-reviews.js';
import { registerServiceRequestRoutes } from './routes/service-requests.js';
import { registerStaffOrderRoutes } from './routes/staff-orders.js';
import { registerSyncRoutes } from './routes/sync.js';

export interface BuiltApp {
  readonly fastify: FastifyInstance;
  readonly io: SocketIOServer;
  readonly outboxPublisher: OutboxPublisher;
  readonly gameSweeper: GamePresenceSweeper;
  readonly pool: pg.Pool;
  readonly redis: RedisManager;
  readonly rateLimiter: RateLimiter;
  readonly metrics: MetricsRegistry;
  readonly paymentRegistry: PaymentProviderRegistry;
  readonly emailProvider: EmailProvider;
  readonly pushTransport: PushTransport;
  readonly routeAuthRegistry: RouteAuthRecord[];
  close(): Promise<void>;
}

export interface BuildAppOptions {
  readonly env: ApiEnv;
  readonly pool?: pg.Pool;
  readonly emailProvider?: EmailProvider;
  readonly printerAdapter?: PrinterAdapter;
  readonly pushTransport?: PushTransport;
  readonly skipRealtime?: boolean;
}

export async function buildApp(options: BuildAppOptions): Promise<BuiltApp> {
  const { env } = options;
  const logger = createLogger(env.LOG_LEVEL);
  const pool = options.pool ?? createPgPool(env.DATABASE_URL);
  const redis = new RedisManager(env.REDIS_URL, env.ALLOW_DEGRADED_REDIS, logger);
  await redis.connect();

  const metrics = new MetricsRegistry();
  const rateLimiter = new RateLimiter(() => redis.getClient());
  const routeAuthRegistry: RouteAuthRecord[] = [];

  const fastify = Fastify({
    logger: false,
    trustProxy: resolveTrustProxy(env.TRUST_PROXY),
    bodyLimit: 100 * 1024, // §12.2: JSON body <= 100 KB
    maxParamLength: 256,
    genReqId: (req) => {
      const incoming = req.headers['x-correlation-id'];
      return typeof incoming === 'string' && incoming.length > 0 ? incoming : uuidv7();
    },
  });

  fastify.setValidatorCompiler(validatorCompiler);
  fastify.setSerializerCompiler(serializerCompiler);

  fastify.addHook('onRequest', async (request, reply) => {
    const traceCtx = parseOrCreateTraceContext(request.headers['traceparent']);
    enterTraceContext(traceCtx);
    request.correlationId = request.id;
    reply.header('x-correlation-id', request.correlationId);
    reply.header('x-trace-id', traceCtx.traceId);
    reply.header('traceparent', formatTraceparent(traceCtx));
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (env.MAINTENANCE_MODE && isMaintenanceBlockedRequest(request.url)) {
      reply.header('Retry-After', '120');
      const maintErr = new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'TableFlow is undergoing brief scheduled maintenance. Please retry shortly.',
        retryable: true,
        details: { maintenance: true },
      });
      return reply
        .code(503)
        .send(toProblemDetails(maintErr, request.url, request.correlationId));
    }
  });

  fastify.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions.url ?? request.url;
    const traceCtx = getActiveTraceContext();
    metrics.recordHttpRequest(request.method, route, reply.statusCode);
    logger.info({
      correlationId: request.correlationId,
      traceId: traceCtx?.traceId,
      method: request.method,
      route,
      statusCode: reply.statusCode,
      tenantId: request.actor?.tenantId,
      venueId: request.actor?.venueId,
    });
    exportOtlpSpanIfConfigured(
      env.OTEL_EXPORTER_OTLP_ENDPOINT,
      'tableflow-api',
      `${request.method} ${route}`,
      traceCtx,
      {
        'http.method': request.method,
        'http.route': route,
        'http.status_code': reply.statusCode,
      },
      reply.statusCode,
    );
  });

  await fastify.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
      },
    },
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: env.NODE_ENV === 'production' ? { maxAge: 31536000, preload: true } : false,
  });

  await fastify.register(cors, {
    origin: (origin, cb) => {
      cb(null, isAllowedCorsOrigin(origin, env));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  await fastify.register(cookie);

  await fastify.register(swagger, {
    openapi: {
      info: {
        title: 'TableFlow API',
        description: 'Restaurant floor, kitchen, payment, and guest engagement API',
        version: '0.1.0',
      },
      servers: [{ url: env.API_PUBLIC_URL }],
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          deviceToken: { type: 'apiKey', in: 'header', name: 'x-device-token' },
        },
      },
    },
    transform: jsonSchemaTransform,
  });

  if (env.NODE_ENV !== 'production') {
    await fastify.register(swaggerUi, {
      routePrefix: '/docs',
      uiConfig: { docExpansion: 'list' },
    });
  }

  registerAuthHooks(fastify, {
    pool,
    jwtAccessSecret: env.JWT_ACCESS_SECRET,
    guestSessionSecret: env.GUEST_SESSION_SECRET,
    isProd: env.NODE_ENV === 'production',
    cookieDomain: env.COOKIE_DOMAIN,
    registry: routeAuthRegistry,
  });
  registerIdempotencyHooks(fastify, pool);

  fastify.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      const retryAfter = error.details?.['retryAfterSeconds'];
      if (error.code === ErrorCode.RATE_LIMIT_EXCEEDED && typeof retryAfter === 'number') {
        reply.header('Retry-After', String(retryAfter));
      }
      return reply
        .code(error.httpStatus)
        .send(toProblemDetails(error, request.url, request.correlationId));
    }

    if (hasZodFastifySchemaValidationErrors(error)) {
      const validationErr = new AppError({
        code: ErrorCode.VALIDATION_ERROR,
        httpStatus: 400,
        message: 'Request validation failed',
        details: { issues: error.validation },
      });
      return reply
        .code(400)
        .send(toProblemDetails(validationErr, request.url, request.correlationId));
    }

    const fastifyErr = error as { statusCode?: number; message?: string };
    if (
      typeof fastifyErr.statusCode === 'number' &&
      fastifyErr.statusCode >= 400 &&
      fastifyErr.statusCode < 500
    ) {
      const clientErr = new AppError({
        code: ErrorCode.VALIDATION_ERROR,
        httpStatus: fastifyErr.statusCode,
        message:
          fastifyErr.statusCode === 413
            ? 'Request payload exceeds maximum allowed size'
            : (fastifyErr.message ?? 'Invalid request'),
      });
      return reply
        .code(fastifyErr.statusCode)
        .send(toProblemDetails(clientErr, request.url, request.correlationId));
    }

    logger.error(
      {
        correlationId: request.correlationId,
        errName: error instanceof Error ? error.name : 'UnknownError',
        errMessage: error instanceof Error ? error.message : String(error),
      },
      'Unhandled server error',
    );
    void reportSentryException({
      dsn: env.SENTRY_DSN,
      environment: env.DEPLOY_ENV ?? env.NODE_ENV,
      service: 'tableflow-api',
      error,
      route: request.routeOptions.url ?? request.url.split('?')[0],
      correlationId: request.correlationId,
      traceId: getActiveTraceContext()?.traceId,
    });
    const internalErr = new AppError({
      code: ErrorCode.INTERNAL_ERROR,
      httpStatus: 500,
      message: 'An unexpected error occurred',
      retryable: true,
    });
    return reply
      .code(500)
      .send(toProblemDetails(internalErr, request.url, request.correlationId));
  });

  const paymentRegistry = createPaymentProviderRegistry({
    defaultProvider: env.PAYMENT_PROVIDER_DEFAULT,
    stripeSecretKey: env.STRIPE_SECRET_KEY,
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET,
    razorpayKeyId: env.RAZORPAY_KEY_ID,
    razorpayKeySecret: env.RAZORPAY_KEY_SECRET,
    razorpayWebhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
  });

  const emailProvider =
    options.emailProvider ??
    createEmailProvider({
      provider: env.NODE_ENV === 'test' ? 'memory' : env.EMAIL_PROVIDER,
      from: env.EMAIL_FROM,
      smtpHost: env.SMTP_HOST,
      smtpPort: env.SMTP_PORT,
      resendApiKey: env.RESEND_API_KEY,
    });

  const pushTransport: PushTransport =
    options.pushTransport ??
    (env.VAPID_PUBLIC_KEY !== undefined && env.VAPID_PUBLIC_KEY.length > 0 && env.NODE_ENV !== 'test'
      ? new VapidFetchPushTransport(env.VAPID_PUBLIC_KEY)
      : new NoopPushTransport());

  registerOpsRoutes(fastify, {
    pool,
    redis,
    metrics,
    allowDegradedRedis: env.ALLOW_DEGRADED_REDIS,
  });
  registerAuthRoutes(fastify, { pool, env, rateLimiter });
  registerDeviceRoutes(fastify, pool);
  registerAdminAuditRoutes(fastify, pool);
  registerAdminOpsRoutes(fastify, pool, redis);
  registerAdminCatalogRoutes(fastify, pool, redis);
  registerAdminFloorRoutes(fastify, pool, env);
  registerPublicCatalogRoutes(fastify, pool, redis);
  registerGuestSessionRoutes(fastify, { pool, env, rateLimiter });
  registerGuestOrderingRoutes(fastify, pool);
  registerGuestPrivacyRoutes(fastify, { pool, env });
  registerStaffOrderRoutes(fastify, pool, options.printerAdapter);
  registerKdsRoutes(fastify, pool);
  registerServiceRequestRoutes(fastify, pool, pushTransport);
  registerPushRoutes(fastify, { pool, env });
  registerBillingRoutes(fastify, { pool, env, paymentRegistry, rateLimiter });
  registerReceiptsReviewRoutes(fastify, { pool, env, emailProvider });
  registerEngagementRoutes(fastify, { pool, env, rateLimiter, redis });
  registerSyncRoutes(fastify, pool);

  const { io, closeAdapter } = await createRealtimeGateway({
    httpServer: fastify.server,
    env,
    pool,
    redisManager: redis,
    metrics,
    logger,
  });

  const outboxPublisher = new OutboxPublisher(pool, io, metrics, logger, 1000, {
    databaseUrl: env.DATABASE_URL,
    directDatabaseUrl: resolveDirectDatabaseUrl(env),
  });
  const gameSweeper = new GamePresenceSweeper(
    pool,
    redis,
    {
      forfeitMs: env.GAME_FORFEIT_MS,
      minMovesForReward: env.GAME_FORFEIT_MIN_MOVES,
      pairCooldownSeconds: env.GAME_FORFEIT_PAIR_COOLDOWN_S,
    },
    logger,
  );
  if (options.skipRealtime !== true) {
    outboxPublisher.start();
    gameSweeper.start();
  }

  return {
    fastify,
    io,
    outboxPublisher,
    gameSweeper,
    pool,
    redis,
    rateLimiter,
    metrics,
    paymentRegistry,
    emailProvider,
    pushTransport,
    routeAuthRegistry,
    async close() {
      await gameSweeper.stop();
      await outboxPublisher.stop();
      await io.close();
      await closeAdapter();
      await fastify.close();
      await redis.close();
      if (options.pool === undefined) {
        await pool.end();
      }
    },
  };
}
