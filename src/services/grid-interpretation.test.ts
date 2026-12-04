import assert from "node:assert/strict";
import test from "node:test";
import { env } from "node:process";
import {
  addGeminiSourceAttribution,
  GeminiServiceError,
  logGeminiFallback,
  requestGeminiText,
} from "./gemini-service.ts";
import {
  buildImmediateIntentResponse,
  buildDeterministicGridInterpretation,
  buildIntentSpecificInterpretation,
  classifyControlRoomIntent,
  interpretControlRoomQuestion,
  interpretWithAiFallback,
  type GridInterpretationEvidence,
} from "./grid-interpretation.ts";
import {
  logControlRoomDiagnostic,
  logControlRoomRequestStart,
} from "./control-room-diagnostics.ts";

const baseEvidence: GridInterpretationEvidence = {
  provenance: ["External weather inputs", "Modelled grid estimates"],
};

const intentEvidence: GridInterpretationEvidence = {
  ...baseEvidence,
  weatherFetchedAt: "2026-10-22T06:00:00.000Z",
  weatherLocations: [
    {
      state: "Delhi",
      capital: "New Delhi",
      observedAt: "2026-10-22T06:00:00.000Z",
      temperatureCelsius: 29,
      precipitationMm: 0,
      windSpeedKmh: 12,
      cloudCoverPercent: 20,
    },
    {
      state: "Maharashtra",
      capital: "Mumbai",
      observedAt: "2026-10-22T06:00:00.000Z",
      temperatureCelsius: 31,
      precipitationMm: 2,
      windSpeedKmh: 17,
      cloudCoverPercent: 55,
    },
  ],
  optimizer: {
    recommendedActions: [
      {
        state: "Delhi",
        action: "dispatch_battery",
        targetMw: 20,
        reason: "Supplied optimizer reason",
      },
    ],
  },
};

async function withProviderMocks<T>(
  apiKey: string | undefined,
  fetchMock: typeof fetch,
  run: () => Promise<T>,
): Promise<T> {
  const originalFetch = globalThis.fetch;
  const hadApiKey = Object.hasOwn(env, "GEMINI_API_KEY");
  const originalApiKey = env.GEMINI_API_KEY;

  globalThis.fetch = fetchMock;
  if (apiKey === undefined) {
    delete env.GEMINI_API_KEY;
  } else {
    env.GEMINI_API_KEY = apiKey;
  }

  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
    if (hadApiKey) {
      env.GEMINI_API_KEY = originalApiKey;
    } else {
      delete env.GEMINI_API_KEY;
    }
  }
}

test("high forecast risk is compared to its configured threshold and prompts verification", () => {
  const result = buildDeterministicGridInterpretation({
    ...baseEvidence,
    forecastRisk: { projectedRiskPercent: 32, thresholdPercent: 20, horizonHours: 24 },
    grid: { stressIndex: 76, reserveMarginPercent: 4 },
  });

  assert.match(result.content, /at or above the configured 20% threshold/);
  assert.match(result.content, /Forecast horizon: 24 hours/);
  assert.match(result.content, /Review the underlying forecast/);
  assert.match(result.content, /model estimates/);
  assert.match(result.content, /not a calibrated probability/);
  assert.match(result.content, /No verified live SCADA\/PMU/);
});

test("low forecast risk is not presented as proof that the grid is safe", () => {
  const result = buildDeterministicGridInterpretation({
    ...baseEvidence,
    forecastRisk: { projectedRiskPercent: 4, thresholdPercent: 20 },
    grid: { reserveMarginPercent: 18 },
  });

  assert.match(result.content, /below the configured 20% threshold/);
  assert.match(result.content, /does not establish that the grid is safe/);
});

test("missing metrics are reported without inventing values", () => {
  const result = buildDeterministicGridInterpretation(baseEvidence);

  assert.match(
    result.content,
    /No numeric forecast, grid-engine, or simulation metrics were supplied/,
  );
  assert.match(result.content, /The available evidence is insufficient/);
  assert.doesNotMatch(result.content, /0%|0 MW|0 MWh/);
});

test("hii returns a brief greeting without running grid analysis", async () => {
  let requestCalled = false;
  const immediate = buildImmediateIntentResponse("hii");
  assert.ok(immediate);
  assert.equal(immediate.mode, "deterministic");
  assert.match(immediate.content, /^Hello\./);
  assert.doesNotMatch(immediate.content, /national|reserve|risk|Monte Carlo/i);

  const result = await interpretControlRoomQuestion("hii", intentEvidence, async () => {
    requestCalled = true;
    return "unexpected provider output";
  });
  assert.equal(requestCalled, false);
  assert.equal(result.mode, "deterministic");
  assert.deepEqual(result.sources, ["Control Room greeting"]);
  assert.ok(!result.sources.includes("Gemini 3.1 Flash-Lite"));
});

test("a greeting combined with a grid status question routes to grid analysis", () => {
  assert.equal(classifyControlRoomIntent("hello, what's the grid status?"), "grid_status");
});

test("weather questions summarize only supplied observations and identify snapshot coverage", async () => {
  let requestCalled = false;
  const result = await interpretControlRoomQuestion(
    "what's the weather today?",
    intentEvidence,
    async () => {
      requestCalled = true;
      return "unexpected provider output";
    },
  );

  assert.equal(requestCalled, false);
  assert.match(result.content, /state-capital locations in the supplied snapshot \(2 locations\)/);
  assert.match(result.content, /temperature ranges from 29°C to 31°C/);
  assert.match(result.content, /precipitation from 0 to 2 mm/);
  assert.match(result.content, /observations, not a forecast/);
  assert.match(
    result.content,
    /does not include hourly forecast periods or precipitation-probability/,
  );
  assert.ok(result.sources.includes("Open-Meteo current weather observations"));
  assert.ok(!result.sources.includes("Gemini 3.1 Flash-Lite"));
});

test("missing weather fields do not produce fabricated conditions", () => {
  const result = buildIntentSpecificInterpretation("weather", "weather today", baseEvidence);
  assert.match(result.content, /No suitable weather observations are present/);
  assert.doesNotMatch(result.content, /°C| mm| km\/h|%/);
});

test("a named supported weather location is respected", () => {
  const result = buildIntentSpecificInterpretation(
    "weather",
    "what is the weather in Maharashtra today?",
    intentEvidence,
  );
  assert.match(result.content, /Mumbai, Maharashtra/);
  assert.match(result.content, /31°C/);
  assert.match(result.content, /2 mm current precipitation/);
  assert.doesNotMatch(result.content, /New Delhi|temperature ranges from/);
});

test("an unsupported named weather location is not replaced with a national summary", () => {
  const result = buildIntentSpecificInterpretation(
    "weather",
    "what is the weather in London today?",
    intentEvidence,
  );
  assert.match(result.content, /No weather observation for London/);
  assert.doesNotMatch(result.content, /temperature ranges/);
});

test("Gemini failure for a grid question returns evidence-grounded fallback", async () => {
  const result = await interpretControlRoomQuestion(
    "hello, what's the grid status?",
    {
      ...intentEvidence,
      grid: { stressIndex: 76, reserveMarginPercent: 4 },
    },
    async () => {
      throw new GeminiServiceError("provider_error", "safe generic failure");
    },
  );
  assert.equal(result.mode, "deterministic");
  assert.equal(result.fallbackReason, "provider_error");
  assert.match(result.content, /Grid stress index: 76\/100/);
  assert.ok(result.sources.includes("Deterministic evidence fallback"));
});

test("grid-risk questions retain the detailed evidence-grounded interpretation", async () => {
  const result = await interpretControlRoomQuestion(
    "What is the blackout risk and reserve status?",
    {
      ...intentEvidence,
      grid: { stressIndex: 76, reserveMarginPercent: 4 },
      forecastRisk: { projectedRiskPercent: 32, thresholdPercent: 20, horizonHours: 24 },
    },
    async () => {
      throw new GeminiServiceError("provider_error", "provider unavailable");
    },
  );
  assert.equal(
    classifyControlRoomIntent("What is the blackout risk and reserve status?"),
    "grid_status",
  );
  assert.match(result.content, /at or above the configured 20% threshold/);
  assert.match(result.content, /not a calibrated probability/);
  assert.match(result.content, /No verified live SCADA\/PMU/);
});

test("historical provider failure uses only supplied replay values and labels fallback", async () => {
  const result = await interpretControlRoomQuestion(
    "What happened in the Texas 2021 historical replay?",
    {
      ...intentEvidence,
      historicalReplay: {
        dataAvailable: true,
        replayStart: "2021-02-10",
        replayEnd: "2021-02-20",
        peakDemandMw: 70_000,
        maximumBlackoutProbability: 22,
      },
    },
    async () => {
      throw new GeminiServiceError("provider_error", "provider unavailable");
    },
  );
  assert.equal(result.mode, "deterministic");
  assert.match(result.content, /Peak demand: 70000 MW/);
  assert.match(result.content, /Maximum simulated blackout estimate: 22%/);
  assert.ok(result.sources.includes("Deterministic evidence fallback"));
  assert.doesNotMatch(result.content, /80,000 MW|35%/);
});

test("optimizer answer contains only supplied recommendations", () => {
  const result = buildIntentSpecificInterpretation(
    "optimizer",
    "What actions do you recommend?",
    intentEvidence,
  );
  assert.match(result.content, /Delhi: dispatch battery \(20 MW\) — Supplied optimizer reason/);
  assert.match(result.content, /not dispatch instructions/);
  assert.doesNotMatch(result.content, /Mumbai|procure reserve|activate demand response/);
});

test("intent-routed deterministic responses are never attributed to Gemini", () => {
  for (const question of ["hello", "weather today", "what action do you recommend?"]) {
    const result = buildIntentSpecificInterpretation(
      classifyControlRoomIntent(question),
      question,
      intentEvidence,
    );
    assert.equal(result.mode, "deterministic");
    assert.ok(!addGeminiSourceAttribution(result).sources.includes("Gemini 3.1 Flash-Lite"));
  }
});

test("conflicting reserve and seeded simulation indicators are called out", () => {
  const result = buildDeterministicGridInterpretation({
    ...baseEvidence,
    grid: { reserveMarginPercent: 18 },
    monteCarlo: { simulations: 10_000, blackoutEstimatePercent: 24 },
  });

  assert.match(result.content, /these model signals disagree/);
  assert.match(result.content, /10,000 seeded runs/);
});

test("provider failure returns the deterministic interpretation without exposing the error", async () => {
  const result = await interpretWithAiFallback(
    {
      ...baseEvidence,
      simulationScenario: {
        label: "test scenario",
        stressIndex: 82,
      },
    },
    async () => {
      throw new Error("provider secret and internal response");
    },
  );

  assert.equal(result.mode, "deterministic");
  assert.equal(result.fallbackReason, "provider_error");
  assert.match(result.content, /Interactive scenario stress index: 82\/100/);
  assert.ok(result.sources.includes("Deterministic evidence fallback"));
  assert.doesNotMatch(result.content, /provider secret|internal response/);
});

test("an empty provider answer uses the deterministic interpretation", async () => {
  const result = await interpretWithAiFallback(baseEvidence, async () => "  ");

  assert.equal(result.mode, "deterministic");
  assert.equal(result.fallbackReason, "empty_response");
  assert.match(result.content, /No numeric forecast/);
});

test("classified provider failures retain only their structured fallback reason", async (t) => {
  const cases = [
    ["not_configured", "configuration detail containing a secret"],
    ["provider_error", "provider payload containing grid data"],
    ["timeout", "request detail"],
    ["invalid_response", "malformed response content"],
    ["empty_response", "empty response detail"],
  ] as const;

  for (const [reason, sensitiveMessage] of cases) {
    await t.test(reason, async () => {
      const result = await interpretWithAiFallback(baseEvidence, async () => {
        throw new GeminiServiceError(reason, sensitiveMessage);
      });

      assert.equal(result.mode, "deterministic");
      assert.equal(result.fallbackReason, reason);
      assert.ok(result.sources.includes("Deterministic evidence fallback"));
      assert.doesNotMatch(result.content, /secret|payload containing grid data|response detail/);
    });
  }
});

test("a non-empty provider answer retains evidence provenance", async () => {
  const result = await interpretWithAiFallback(
    baseEvidence,
    async () => "Grounded provider answer",
  );

  assert.equal(result.mode, "ai");
  assert.equal(result.content, "Grounded provider answer");
  assert.deepEqual(result.sources, baseEvidence.provenance);
  assert.deepEqual(addGeminiSourceAttribution(result).sources, [
    "Gemini 3.1 Flash-Lite",
    ...baseEvidence.provenance,
  ]);
});

test("deterministic fallback is never attributed to Gemini", async () => {
  const result = await interpretWithAiFallback(baseEvidence, async () => {
    throw new GeminiServiceError("provider_error", "sensitive provider details");
  });

  assert.equal(result.mode, "deterministic");
  assert.ok(result.sources.includes("Deterministic evidence fallback"));
  assert.ok(!addGeminiSourceAttribution(result).sources.includes("Gemini 3.1 Flash-Lite"));
});

test("fallback diagnostics log a correlated safe reason without response data", () => {
  const originalWarn = console.warn;
  const logged: unknown[][] = [];
  console.warn = (...args: unknown[]) => logged.push(args);

  try {
    logGeminiFallback(
      "provider_error",
      { category: "network_failure" },
      "11111111-1111-4111-8111-111111111111",
    );
  } finally {
    console.warn = originalWarn;
  }

  assert.deepEqual(logged, [
    [
      "Control Room request lifecycle",
      {
        event: "deterministic_fallback",
        requestId: "11111111-1111-4111-8111-111111111111",
        mode: "deterministic",
        reasonCategory: "network_failure",
        status: "provider_error",
        model: "gemini-3.1-flash-lite",
      },
    ],
  ]);
});

test("HTTP fallback diagnostics log only correlated status and category", () => {
  const originalWarn = console.warn;
  const logged: unknown[][] = [];
  console.warn = (...args: unknown[]) => logged.push(args);

  try {
    logGeminiFallback(
      "provider_error",
      { category: "http_error", httpStatus: 403 },
      "11111111-1111-4111-8111-111111111111",
    );
  } finally {
    console.warn = originalWarn;
  }

  assert.deepEqual(logged, [
    [
      "Control Room request lifecycle",
      {
        event: "deterministic_fallback",
        requestId: "11111111-1111-4111-8111-111111111111",
        mode: "deterministic",
        reasonCategory: "http_error",
        status: "provider_error",
        httpStatus: 403,
        model: "gemini-3.1-flash-lite",
      },
    ],
  ]);
});

test("provider lifecycle events share a request ID and exclude prompts, responses, and credentials", async () => {
  const requestId = "22222222-2222-4222-8222-222222222222";
  const answerText = "Private response text should never enter diagnostic logs";
  const secret = "mock-secret-key-must-not-be-logged";
  const originalInfo = console.info;
  const originalWarn = console.warn;
  const originalError = console.error;
  const logged: unknown[][] = [];
  console.info = (...args: unknown[]) => logged.push(args);
  console.warn = (...args: unknown[]) => logged.push(args);
  console.error = (...args: unknown[]) => logged.push(args);

  try {
    await withProviderMocks(
      secret,
      (async () =>
        new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: answerText }] } }] }),
          { status: 200 },
        )) as typeof fetch,
      async () => {
        logControlRoomRequestStart(requestId, "grid_status");
        assert.equal(
          await requestGeminiText({ prompt: "Private prompt text" }, 1_000, requestId),
          answerText,
        );
      },
    );
  } finally {
    console.info = originalInfo;
    console.warn = originalWarn;
    console.error = originalError;
  }

  const serializedLogs = JSON.stringify(logged);
  assert.ok(logged.length > 0);
  assert.ok(
    logged.every(([, fields]) => (fields as { requestId?: string }).requestId === requestId),
  );
  assert.match(serializedLogs, /provider_attempt_started/);
  assert.match(serializedLogs, /request_received/);
  assert.match(serializedLogs, /intent_classified/);
  assert.match(serializedLogs, /provider_response_accepted/);
  assert.match(serializedLogs, /provider_final_status/);
  assert.doesNotMatch(serializedLogs, /Private response text|Private prompt text|mock-secret-key/);
});

test("provider failure and deterministic fallback retain the same request ID", async () => {
  const requestId = "33333333-3333-4333-8333-333333333333";
  const originalInfo = console.info;
  const originalWarn = console.warn;
  const originalError = console.error;
  const logged: unknown[][] = [];
  console.info = (...args: unknown[]) => logged.push(args);
  console.warn = (...args: unknown[]) => logged.push(args);
  console.error = (...args: unknown[]) => logged.push(args);

  try {
    await withProviderMocks(
      "mock-secret-key",
      (async () => new Response("private provider body", { status: 403 })) as typeof fetch,
      async () => {
        const result = await interpretWithAiFallback(baseEvidence, () =>
          requestGeminiText({}, 1_000, requestId),
        );
        assert.equal(result.mode, "deterministic");
        assert.ok(result.sources.includes("Deterministic evidence fallback"));
        assert.ok(!addGeminiSourceAttribution(result).sources.includes("Gemini 3.1 Flash-Lite"));
        logGeminiFallback("provider_error", { category: "http_error", httpStatus: 403 }, requestId);
      },
    );
  } finally {
    console.info = originalInfo;
    console.warn = originalWarn;
    console.error = originalError;
  }

  const serializedLogs = JSON.stringify(logged);
  assert.ok(
    logged.every(([, fields]) => (fields as { requestId?: string }).requestId === requestId),
  );
  assert.match(serializedLogs, /provider_final_status/);
  assert.match(serializedLogs, /deterministic_fallback/);
  assert.doesNotMatch(serializedLogs, /private provider body|mock-secret-key/);
});

test("diagnostic fields reject content-shaped and unsafe values", () => {
  const originalInfo = console.info;
  const logged: unknown[][] = [];
  console.info = (...args: unknown[]) => logged.push(args);

  try {
    logControlRoomDiagnostic("44444444-4444-4444-8444-444444444444", "intent_classified", {
      intent: "grid status with operator prompt",
      sourceCategory: "answer body",
      status: "secret-value",
      model: "gemini-3.1-flash-lite",
    });

    test("request receipt and intent classification share a correlation ID", () => {
      const originalInfo = console.info;
      const logged: unknown[][] = [];
      console.info = (...args: unknown[]) => logged.push(args);
      const requestId = "99999999-9999-4999-8999-999999999999";

      try {
        logControlRoomRequestStart(requestId, "grid_status");
      } finally {
        console.info = originalInfo;
      }

      assert.deepEqual(
        logged.map(([, fields]) => fields),
        [
          { event: "request_received", requestId },
          { event: "intent_classified", requestId, intent: "grid_status" },
        ],
      );
    });
  } finally {
    console.info = originalInfo;
  }

  assert.deepEqual(logged, [
    [
      "Control Room request lifecycle",
      {
        event: "intent_classified",
        requestId: "44444444-4444-4444-8444-444444444444",
        model: "gemini-3.1-flash-lite",
      },
    ],
  ]);
});

test("provider reports not_configured without calling fetch when the API key is missing", async () => {
  let fetchCalled = false;
  await withProviderMocks(
    undefined,
    (async () => {
      fetchCalled = true;
      throw new Error("fetch must not be called");
    }) as typeof fetch,
    async () => {
      await assert.rejects(
        () => requestGeminiText({}),
        (error: unknown) => {
          assert.ok(error instanceof GeminiServiceError);
          assert.equal(error.reason, "not_configured");
          assert.deepEqual(error.diagnostic, { category: "configuration" });
          return true;
        },
      );
    },
  );
  assert.equal(fetchCalled, false);
});

test("provider classifies an aborted request as timeout", async () => {
  let fetchCalls = 0;
  const requestId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const originalInfo = console.info;
  const originalWarn = console.warn;
  const logged: unknown[][] = [];
  console.info = (...args: unknown[]) => logged.push(args);
  console.warn = (...args: unknown[]) => logged.push(args);
  const fetchMock = ((input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      fetchCalls += 1;
      init?.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      );
    })) as typeof fetch;

  try {
    await withProviderMocks("mock-api-key", fetchMock, () =>
      assert.rejects(
        () => requestGeminiText({}, 5, requestId),
        (error: unknown) => {
          assert.ok(error instanceof GeminiServiceError);
          assert.equal(error.reason, "timeout");
          assert.deepEqual(error.diagnostic, { category: "timeout" });
          return true;
        },
      ),
    );
  } finally {
    console.info = originalInfo;
    console.warn = originalWarn;
  }
  assert.equal(fetchCalls, 1);
  assert.match(JSON.stringify(logged), /request_timed_out/);
  assert.ok(
    logged.every(([, fields]) => (fields as { requestId?: string }).requestId === requestId),
  );
});

test("provider retries transient statuses and succeeds after a retry", async (t) => {
  const statuses = [408, 429, 500, 502, 503, 504];
  for (const status of statuses) {
    await t.test(String(status), async () => {
      let fetchCalls = 0;
      const fetchMock = (async () => {
        fetchCalls += 1;
        if (fetchCalls === 1) {
          return new Response(JSON.stringify({ error: { code: status, status: "UNAVAILABLE" } }), {
            status,
            headers: { "Retry-After": "0" },
          });
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "Recovered provider response" }] } }],
          }),
          { status: 200 },
        );
      }) as typeof fetch;

      await withProviderMocks("mock-api-key", fetchMock, async () => {
        assert.equal(await requestGeminiText({}), "Recovered provider response");
      });
      assert.equal(fetchCalls, 2);
    });
  }
});

test("provider stops after two retries and preserves deterministic fallback with safe logs", async () => {
  let fetchCalls = 0;
  const fetchMock = (async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        error: {
          code: 503,
          status: "UNAVAILABLE",
          message: "Raw provider response and sensitive prompt",
        },
      }),
      { status: 503 },
    );
  }) as typeof fetch;
  const originalInfo = console.info;
  const originalWarn = console.warn;
  const logged: unknown[][] = [];
  console.info = (...args: unknown[]) => logged.push(args);
  console.warn = (...args: unknown[]) => logged.push(args);
  const startedAt = Date.now();
  const requestId = "55555555-5555-4555-8555-555555555555";

  try {
    await withProviderMocks("mock-api-key", fetchMock, async () => {
      const result = await interpretWithAiFallback(baseEvidence, () =>
        requestGeminiText({}, 20_000, requestId),
      );

      assert.equal(result.mode, "deterministic");
      assert.equal(result.fallbackReason, "provider_error");
      assert.deepEqual(result.fallbackDiagnostic, { category: "http_error", httpStatus: 503 });
      assert.ok(result.sources.includes("Deterministic evidence fallback"));
      logGeminiFallback(result.fallbackReason, result.fallbackDiagnostic!, requestId);
    });
  } finally {
    console.info = originalInfo;
    console.warn = originalWarn;
  }

  assert.equal(fetchCalls, 3);
  assert.ok(Date.now() - startedAt >= 350, "retries should use increasing non-zero delays");
  const serializedLogs = JSON.stringify(logged);
  assert.equal(
    logged.filter(
      ([, fields]) => (fields as { event?: string }).event === "provider_attempt_started",
    ).length,
    3,
  );
  assert.equal(
    logged.filter(
      ([, fields]) => (fields as { event?: string }).event === "provider_attempt_completed",
    ).length,
    3,
  );
  assert.match(serializedLogs, /provider_retries_exhausted/);
  assert.match(serializedLogs, /deterministic_fallback/);
  assert.ok(
    logged.every(([, fields]) => (fields as { requestId?: string }).requestId === requestId),
  );
  assert.doesNotMatch(serializedLogs, /Raw provider response|sensitive prompt|mock-api-key/);
});

test("provider does not retry permanent client errors", async () => {
  const cases = [
    { status: 400, providerStatus: "INVALID_ARGUMENT" },
    { status: 401, providerStatus: "UNAUTHENTICATED" },
    { status: 403, providerStatus: "PERMISSION_DENIED" },
    { status: 404, providerStatus: "NOT_FOUND" },
  ] as const;
  const originalError = console.error;
  console.error = () => {};

  try {
    for (const { status, providerStatus } of cases) {
      let fetchCalls = 0;
      const fetchMock = (async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ error: { code: status, status: providerStatus } }), {
          status,
        });
      }) as typeof fetch;

      await withProviderMocks("mock-api-key", fetchMock, () =>
        assert.rejects(
          () => requestGeminiText({}),
          (error: unknown) => {
            assert.ok(error instanceof GeminiServiceError);
            assert.equal(error.reason, "provider_error");
            assert.deepEqual(error.diagnostic, { category: "http_error", httpStatus: status });
            return true;
          },
        ),
      );
      assert.equal(fetchCalls, 1);
    }
  } finally {
    console.error = originalError;
  }
});

test("provider respects Retry-After within the overall timeout budget", async () => {
  let fetchCalls = 0;
  const fetchMock = (async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ error: { code: 503, status: "UNAVAILABLE" } }), {
      status: 503,
      headers: { "Retry-After": "1" },
    });
  }) as typeof fetch;
  const startedAt = Date.now();

  await withProviderMocks("mock-api-key", fetchMock, async () =>
    assert.rejects(
      () => requestGeminiText({}, 100),
      (error: unknown) => {
        assert.ok(error instanceof GeminiServiceError);
        assert.equal(error.reason, "provider_error");
        return true;
      },
    ),
  );
  assert.equal(fetchCalls, 1);
  assert.ok(Date.now() - startedAt < 500, "Retry-After must not exceed the operation timeout");
});

test("provider times out while waiting for Retry-After", async () => {
  let fetchCalls = 0;
  const fetchMock = ((_input: RequestInfo | URL, init?: RequestInit) => {
    fetchCalls += 1;
    if (fetchCalls === 1) {
      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: 503, status: "UNAVAILABLE" } }), {
          status: 503,
          headers: { "Retry-After": "1" },
        }),
      );
    }
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      );
    });
  }) as typeof fetch;

  await withProviderMocks("mock-api-key", fetchMock, () =>
    assert.rejects(
      () => requestGeminiText({}, 1_200),
      (error: unknown) => {
        assert.ok(error instanceof GeminiServiceError);
        assert.equal(error.reason, "timeout");
        assert.deepEqual(error.diagnostic, { category: "timeout" });
        return true;
      },
    ),
  );
  assert.equal(fetchCalls, 2);
});

test("provider classifies HTTP 404 as provider_error without exposing the response body", async () => {
  const fetchMock = (async () =>
    new Response(
      JSON.stringify({
        error: {
          code: 404,
          status: "NOT_FOUND",
          message:
            "Model gemini-3.1-flash-lite not found. Sensitive prompt: TEST_PROMPT; key: TEST_SECRET",
        },
      }),
      { status: 404 },
    )) as typeof fetch;
  const originalInfo = console.info;
  const logged: unknown[][] = [];
  console.info = (...args: unknown[]) => logged.push(args);
  const requestId = "66666666-6666-4666-8666-666666666666";

  try {
    await withProviderMocks("mock-api-key", fetchMock, async () => {
      await assert.rejects(
        () => requestGeminiText({}, 1_000, requestId),
        (error: unknown) => {
          assert.ok(error instanceof GeminiServiceError);
          assert.equal(error.reason, "provider_error");
          assert.deepEqual(error.diagnostic, { category: "http_error", httpStatus: 404 });
          assert.doesNotMatch(error.message, /TEST_PROMPT|TEST_SECRET|404/);
          return true;
        },
      );
    });
  } finally {
    console.info = originalInfo;
  }

  assert.ok(
    logged.some(
      ([, fields]) => (fields as { providerStatus?: string }).providerStatus === "NOT_FOUND",
    ),
  );
  assert.ok(
    logged.every(([, fields]) => (fields as { requestId?: string }).requestId === requestId),
  );
  assert.doesNotMatch(JSON.stringify(logged), /TEST_PROMPT|TEST_SECRET|Sensitive prompt/);
});

test("provider classifies authentication and quota HTTP errors without logging response bodies", async () => {
  const cases = [
    { httpStatus: 403, providerStatus: "PERMISSION_DENIED", classification: "api_access_or_auth" },
    {
      httpStatus: 429,
      providerStatus: "RESOURCE_EXHAUSTED",
      classification: "quota_or_rate_limit",
    },
  ] as const;

  for (const { httpStatus, providerStatus, classification } of cases) {
    const fetchMock = (async () =>
      new Response(
        JSON.stringify({
          error: {
            code: httpStatus,
            status: providerStatus,
            message: "Sensitive provider details",
          },
        }),
        { status: httpStatus },
      )) as typeof fetch;
    const originalInfo = console.info;
    const logged: unknown[][] = [];
    console.info = (...args: unknown[]) => logged.push(args);
    const requestId = "77777777-7777-4777-8777-777777777777";

    try {
      await withProviderMocks("mock-api-key", fetchMock, async () => {
        await assert.rejects(() => requestGeminiText({}, 1_000, requestId), GeminiServiceError);
      });
    } finally {
      console.info = originalInfo;
    }

    assert.ok(
      logged.some(
        ([, fields]) =>
          (fields as { httpStatus?: number; providerStatus?: string }).httpStatus === httpStatus &&
          (fields as { providerStatus?: string }).providerStatus === providerStatus,
      ),
    );
    assert.ok(
      logged.every(([, fields]) => (fields as { requestId?: string }).requestId === requestId),
    );
    assert.doesNotMatch(JSON.stringify(logged), /Sensitive provider details|mock-api-key/);
  }
});

test("provider classifies a network failure as provider_error without exposing its message", async () => {
  const fetchMock = (async () => {
    throw new Error("network error containing sensitive details");
  }) as typeof fetch;

  await withProviderMocks("mock-api-key", fetchMock, async () => {
    await assert.rejects(
      () => requestGeminiText({}),
      (error: unknown) => {
        assert.ok(error instanceof GeminiServiceError);
        assert.equal(error.reason, "provider_error");
        assert.deepEqual(error.diagnostic, { category: "network_failure" });
        assert.doesNotMatch(error.message, /sensitive details/);
        return true;
      },
    );
  });
});

test("provider classifies malformed JSON as invalid_response", async () => {
  const fetchMock = (async () => new Response("{not json", { status: 200 })) as typeof fetch;

  await withProviderMocks("mock-api-key", fetchMock, async () => {
    await assert.rejects(
      () => requestGeminiText({}),
      (error: unknown) => {
        assert.ok(error instanceof GeminiServiceError);
        assert.equal(error.reason, "invalid_response");
        assert.deepEqual(error.diagnostic, { category: "invalid_response" });
        return true;
      },
    );
  });
});

test("provider classifies an invalid response structure as invalid_response", async () => {
  const payloads = [
    { candidates: "invalid" },
    { candidates: [{ content: { parts: "invalid" } }] },
    { candidates: [{ content: { parts: [{ text: 42 }] } }] },
  ];

  for (const payload of payloads) {
    const fetchMock = (async () => new Response(JSON.stringify(payload))) as typeof fetch;
    await withProviderMocks("mock-api-key", fetchMock, () =>
      assert.rejects(
        () => requestGeminiText({}),
        (error: unknown) => {
          assert.ok(error instanceof GeminiServiceError);
          assert.equal(error.reason, "invalid_response");
          assert.deepEqual(error.diagnostic, { category: "invalid_response" });
          return true;
        },
      ),
    );
  }
});

test("provider classifies valid responses without non-empty candidate text as empty_response", async () => {
  const payloads = [{ candidates: [] }, { candidates: [{ content: { parts: [{ text: "  " }] } }] }];

  for (const payload of payloads) {
    const fetchMock = (async () => new Response(JSON.stringify(payload))) as typeof fetch;
    await withProviderMocks("mock-api-key", fetchMock, () =>
      assert.rejects(
        () => requestGeminiText({}),
        (error: unknown) => {
          assert.ok(error instanceof GeminiServiceError);
          assert.equal(error.reason, "empty_response");
          assert.deepEqual(error.diagnostic, { category: "empty_response" });
          return true;
        },
      ),
    );
  }
});

test("provider returns a valid candidate answer and Gemini source attribution", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const fetchMock = (async (input, init) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: "  Grounded provider answer  " }] } }],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  await withProviderMocks("mock-api-key", fetchMock, async () => {
    const result = await interpretWithAiFallback(baseEvidence, () =>
      requestGeminiText({
        contents: [{ role: "user", parts: [{ text: "Test prompt" }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 10 },
      }),
    );

    assert.equal(result.mode, "ai");
    assert.equal(result.content, "Grounded provider answer");
    assert.deepEqual(addGeminiSourceAttribution(result).sources, [
      "Gemini 3.1 Flash-Lite",
      ...baseEvidence.provenance,
    ]);
  });

  assert.equal(
    requestUrl,
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent",
  );
  assert.equal(requestInit?.method, "POST");
  assert.deepEqual(JSON.parse(String(requestInit?.body)), {
    contents: [{ role: "user", parts: [{ text: "Test prompt" }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 10 },
  });
});

test("HTTP provider failure reaches fallback with safe status diagnostics", async () => {
  const fetchMock = (async () =>
    new Response("sensitive provider body", { status: 400 })) as typeof fetch;
  const originalInfo = console.info;
  const originalWarn = console.warn;
  const logged: unknown[][] = [];
  console.info = (...args: unknown[]) => logged.push(args);
  console.warn = (...args: unknown[]) => logged.push(args);
  const requestId = "88888888-8888-4888-8888-888888888888";

  try {
    await withProviderMocks("mock-api-key", fetchMock, async () => {
      const result = await interpretWithAiFallback(baseEvidence, () =>
        requestGeminiText({}, 1_000, requestId),
      );

      assert.equal(result.mode, "deterministic");
      assert.equal(result.fallbackReason, "provider_error");
      assert.deepEqual(result.fallbackDiagnostic, {
        category: "http_error",
        httpStatus: 400,
      });
      assert.ok(result.sources.includes("Deterministic evidence fallback"));
      logGeminiFallback(result.fallbackReason!, result.fallbackDiagnostic!, requestId);
    });
  } finally {
    console.info = originalInfo;
    console.warn = originalWarn;
  }

  const serializedLogs = JSON.stringify(logged);
  assert.match(serializedLogs, /provider_attempt_completed/);
  assert.match(serializedLogs, /provider_final_status/);
  assert.match(serializedLogs, /deterministic_fallback/);
  assert.ok(
    logged.every(([, fields]) => (fields as { requestId?: string }).requestId === requestId),
  );
  assert.doesNotMatch(JSON.stringify(logged), /sensitive provider body/);
});
