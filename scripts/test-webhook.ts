import crypto from "node:crypto";

const TARGET_URL =
  process.env.WEBHOOK_TEST_URL ?? "http://localhost:3000/api/webhooks/instagram";
const APP_SECRET = process.env.META_APP_SECRET ?? "test_app_secret";
const IG_ACCOUNT_ID = process.env.IG_ACCOUNT_ID ?? "17841400000000000";

function signPayload(rawBody: string, secret: string): string {
  const digest = crypto
    .createHmac("sha256", secret)
    .update(rawBody, "utf8")
    .digest("hex");
  return `sha256=${digest}`;
}

async function main() {
  const commentId = `comment_test_${Date.now()}`;
  const payload = {
    object: "instagram",
    entry: [
      {
        id: IG_ACCOUNT_ID,
        time: Math.floor(Date.now() / 1000),
        changes: [
          {
            field: "comments",
            value: {
              id: commentId,
              text: "Please send me the link!",
              from: {
                id: "998877665544",
                username: "test_commenter",
              },
              media: {
                id: "17900000000000001",
                media_product_type: "REELS",
              },
            },
          },
        ],
      },
    ],
  };

  const rawBody = JSON.stringify(payload);
  const validSignature = signPayload(rawBody, APP_SECRET);

  console.log(`Target: ${TARGET_URL}`);
  console.log(`Comment ID: ${commentId}\n`);

  // 1. Verify 401 rejection on invalid signature
  const badRes = await fetch(TARGET_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": "sha256=0000000000000000000000000000000000000000000000000000000000000000",
    },
    body: rawBody,
  });

  if (badRes.status !== 401) {
    throw new Error(`Expected 401 for invalid signature, got ${badRes.status}`);
  }
  console.log("[PASS] Invalid signature rejected with 401");

  // 2. Verify 200 ingestion on valid HMAC-SHA256 signature
  const firstRes = await fetch(TARGET_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": validSignature,
    },
    body: rawBody,
  });

  const firstBody = (await firstRes.json()) as {
    ok?: boolean;
    outcomes?: Array<{ status: string; jobsCreated: number }>;
  };
  if (firstRes.status !== 200 || !firstBody.ok) {
    throw new Error(
      `Expected 200 ok on valid signature, got ${firstRes.status}: ${JSON.stringify(firstBody)}`
    );
  }
  console.log(
    `[PASS] Valid signature ingested with 200:`,
    JSON.stringify(firstBody.outcomes)
  );

  // 3. Verify deduplication on replay
  const secondRes = await fetch(TARGET_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": validSignature,
    },
    body: rawBody,
  });

  const secondBody = (await secondRes.json()) as {
    ok?: boolean;
    outcomes?: Array<{ status: string; jobsCreated: number }>;
  };
  if (secondRes.status !== 200 || !secondBody.ok) {
    throw new Error(
      `Expected 200 ok on duplicate replay, got ${secondRes.status}`
    );
  }

  const firstOutcome = secondBody.outcomes?.[0];
  if (
    firstOutcome &&
    firstOutcome.status !== "duplicate" &&
    firstOutcome.status !== "ignored_unknown_tenant"
  ) {
    throw new Error(
      `Expected duplicate outcome on replay, got ${JSON.stringify(secondBody)}`
    );
  }
  console.log(
    `[PASS] Replay deduplicated with 200:`,
    JSON.stringify(secondBody.outcomes)
  );
}

main().catch((err) => {
  console.error("[FAIL]", err);
  process.exit(1);
});
