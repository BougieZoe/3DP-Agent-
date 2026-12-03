/** SSRF gate for consumer-supplied webhook URLs.
 *
 * The URL arrives from a caller and is dereferenced by this server, so these tests assert the
 * refusal itself (nothing is sent, the failure is recorded) rather than the wording of a log
 * line. Every case below is a request a hostile consumer cannot issue from outside but can
 * make us issue from inside.
 */
import { describe, expect, it, vi } from "vitest";

import { deliverWebhook } from "./webhook.js";
import type { CloudEvent } from "./webhook.js";
import {
  describeBlockedAddress,
  resolveWebhookTarget,
  validateWebhookUrl,
  WebhookUrlRejected,
} from "./webhookUrlPolicy.js";

const event: CloudEvent = {
  specversion: "1.0",
  id: "evt_ssrf",
  source: "urn:3dp:capability:photo-to-cad",
  type: "io.3dp.reconstruction.succeeded.v1",
  subject: "job_0123456789ab",
  time: "2026-01-01T00:00:00.000Z",
  datacontenttype: "application/json",
  data: { job_id: "job_0123456789ab" },
};

function rejectionCode(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    if (err instanceof WebhookUrlRejected) return err.code;
    throw err;
  }
  throw new Error("expected the URL to be rejected, but it was accepted");
}

async function asyncRejectionCode(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (err) {
    if (err instanceof WebhookUrlRejected) return err.code;
    throw err;
  }
  throw new Error("expected the URL to be rejected, but it was accepted");
}

function fetchStub(init: { ok: boolean; status: number }) {
  return vi.fn(async () => init as unknown as Response) as unknown as typeof fetch;
}

describe("webhook URL policy", () => {
  it("accepts ordinary public https targets", () => {
    const checked = validateWebhookUrl("https://hooks.customer.example/3dp");
    expect(checked.hostname).toBe("hooks.customer.example");
    expect(checked.literalAddress).toBeNull();
  });

  it("rejects schemes that are not HTTP", () => {
    expect(rejectionCode(() => validateWebhookUrl("file:///etc/passwd"))).toBe("WEBHOOK_URL_SCHEME");
    expect(rejectionCode(() => validateWebhookUrl("gopher://example.com/1"))).toBe("WEBHOOK_URL_SCHEME");
  });

  it("rejects a URL that is not absolute", () => {
    expect(rejectionCode(() => validateWebhookUrl("/hooks/3dp"))).toBe("WEBHOOK_URL_INVALID");
  });

  it("rejects credentials embedded in the URL", () => {
    expect(rejectionCode(() => validateWebhookUrl("https://user:pw@hooks.example.com/x"))).toBe("WEBHOOK_URL_CREDENTIALS");
  });

  it("rejects loopback, link-local and RFC1918 IP literals", () => {
    const targets = [
      "http://127.0.0.1:3000/hook",
      "http://127.9.9.9/hook",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.1.2.3/hook",
      "http://172.16.0.5/hook",
      "http://192.168.1.10/hook",
      "http://100.64.1.1/hook",
      "http://0.0.0.0/hook",
    ];
    for (const target of targets) {
      expect(rejectionCode(() => validateWebhookUrl(target)), target).toBe("WEBHOOK_URL_PRIVATE_TARGET");
    }
  });

  it("rejects IPv6 loopback and IPv4 smuggled inside IPv6", () => {
    const targets = [
      "http://[::1]/hook",
      "http://[::ffff:127.0.0.1]/hook",
      "http://[fd00::1]/hook",
      "http://[fe80::1]/hook",
      "http://[64:ff9b::a00:1]/hook",
    ];
    for (const target of targets) {
      expect(rejectionCode(() => validateWebhookUrl(target)), target).toBe("WEBHOOK_URL_PRIVATE_TARGET");
    }
  });

  it("rejects private-network hostnames before any lookup happens", () => {
    expect(rejectionCode(() => validateWebhookUrl("http://localhost:8080/hook"))).toBe("WEBHOOK_URL_RESERVED_HOST");
    expect(rejectionCode(() => validateWebhookUrl("http://metadata.google.internal/computeMetadata/v1/"))).toBe(
      "WEBHOOK_URL_RESERVED_HOST",
    );
    expect(rejectionCode(() => validateWebhookUrl("http://printer.local/hook"))).toBe("WEBHOOK_URL_RESERVED_HOST");
  });

  it("rejects a public name that resolves into a private range", async () => {
    const code = await asyncRejectionCode(() =>
      resolveWebhookTarget("https://hooks.customer.example/3dp", { resolve: async () => ["10.0.0.7"] }),
    );
    expect(code).toBe("WEBHOOK_URL_PRIVATE_TARGET");
  });

  it("rejects when any one of the answers is private", async () => {
    const code = await asyncRejectionCode(() =>
      resolveWebhookTarget("https://hooks.customer.example/3dp", {
        resolve: async () => ["93.184.216.34", "127.0.0.1"],
      }),
    );
    expect(code).toBe("WEBHOOK_URL_PRIVATE_TARGET");
  });

  it("fails closed when the name cannot be resolved", async () => {
    const code = await asyncRejectionCode(() =>
      resolveWebhookTarget("https://hooks.customer.example/3dp", {
        resolve: async () => {
          throw new Error("ENOTFOUND");
        },
      }),
    );
    expect(code).toBe("WEBHOOK_URL_UNRESOLVABLE");
  });

  it("accepts a name whose answers are all public", async () => {
    const target = await resolveWebhookTarget("https://hooks.customer.example/3dp", {
      resolve: async () => ["93.184.216.34", "2606:4700:4700::1111"],
    });
    expect(target.addresses).toEqual(["93.184.216.34", "2606:4700:4700::1111"]);
  });

  it("leaves genuinely public addresses alone", () => {
    expect(describeBlockedAddress("8.8.8.8")).toBeNull();
    expect(describeBlockedAddress("2606:4700:4700::1111")).toBeNull();
    expect(describeBlockedAddress("169.254.169.254")).toContain("metadata");
  });
});

describe("webhook delivery refuses to be a probe", () => {
  it("does not issue a request at all when the target is loopback", async () => {
    const fetchImpl = fetchStub({ ok: true, status: 204 });
    const delivery = await deliverWebhook({ url: "http://127.0.0.1:9/hook", event, fetchImpl });
    expect(delivery.status).toBe("failed");
    expect(delivery.error).toContain("WEBHOOK_URL_PRIVATE_TARGET");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not issue a request when a public name resolves into the LAN", async () => {
    const fetchImpl = fetchStub({ ok: true, status: 204 });
    const delivery = await deliverWebhook({
      url: "https://hooks.customer.example/3dp",
      event,
      fetchImpl,
      resolveHostname: async () => ["192.168.1.10"],
    });
    expect(delivery.status).toBe("failed");
    expect(delivery.error).toContain("WEBHOOK_URL_PRIVATE_TARGET");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("still delivers to a public target", async () => {
    const fetchImpl = fetchStub({ ok: true, status: 204 });
    const delivery = await deliverWebhook({
      url: "https://hooks.customer.example/3dp",
      event,
      fetchImpl,
      resolveHostname: async () => ["93.184.216.34"],
    });
    expect(delivery.status).toBe("delivered");
    expect(delivery.http_status).toBe(204);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("treats a redirect as a failed delivery instead of following it", async () => {
    const fetchImpl = fetchStub({ ok: false, status: 302 });
    const delivery = await deliverWebhook({
      url: "https://hooks.customer.example/3dp",
      event,
      fetchImpl,
      resolveHostname: async () => ["93.184.216.34"],
    });
    expect(delivery.status).toBe("failed");
    expect(delivery.http_status).toBe(302);
    expect(delivery.error).toContain("redirect");
    const [, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!;
    expect(init.redirect).toBe("manual");
  });

  it("honours the explicit opt-in used by self-hosted deployments", async () => {
    const fetchImpl = fetchStub({ ok: true, status: 204 });
    const delivery = await deliverWebhook({
      url: "http://127.0.0.1:9/hook",
      event,
      fetchImpl,
      allowPrivateTargets: true,
    });
    expect(delivery.status).toBe("delivered");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
