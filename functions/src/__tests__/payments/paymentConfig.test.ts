import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import https from "node:https";
import { HttpsError } from "firebase-functions/v2/https";
import { requireStripe, stripeSecret, stripeWebhookPaymentsSecret } from "../../paymentConfig";

afterEach(() => vi.restoreAllMocks());

describe("Stripe client factory contract", () => {
  it.each([undefined, ""])("keeps the missing-key error for %j", value => {
    let caught: unknown;
    try { requireStripe(value); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(HttpsError);
    expect(caught).toMatchObject({code: "failed-precondition", message: "Stripe is not configured on the server"});
  });

  it("constructs real synchronous clients with independent supplied keys and no requests", () => {
    const forbidden = () => { throw new Error("Unexpected network request in Stripe factory test"); };
    const requests = [vi.spyOn(http, "request").mockImplementation(forbidden), vi.spyOn(https, "request").mockImplementation(forbidden),
      vi.spyOn(http, "get").mockImplementation(forbidden), vi.spyOn(https, "get").mockImplementation(forbidden),
      vi.spyOn(globalThis, "fetch").mockImplementation(forbidden)];
    const first = requireStripe("synthetic_offline_factory_first");
    const second = requireStripe("synthetic_offline_factory_second");
    expect(first).not.toBeInstanceOf(Promise);
    expect(second).not.toBe(first);
    expect(second.constructor).toBe(first.constructor);
    const appliedKey = (client: unknown) => (client as {_authenticator: {_apiKey: string}})._authenticator._apiKey;
    expect(appliedKey(first)).toBe("synthetic_offline_factory_first");
    expect(appliedKey(second)).toBe("synthetic_offline_factory_second");
    for (const request of requests) expect(request).not.toHaveBeenCalled();
  });

  it("keeps both secret declarations without reading their values", () => {
    const secretValue = vi.spyOn(stripeSecret, "value").mockImplementation(() => {throw new Error("Unexpected secret-value read");});
    const webhookValue = vi.spyOn(stripeWebhookPaymentsSecret, "value").mockImplementation(() => {throw new Error("Unexpected secret-value read");});
    expect(stripeSecret.name).toBe("STRIPE_SECRET");
    expect(stripeWebhookPaymentsSecret.name).toBe("STRIPE_WEBHOOK_SECRET_PAYMENTS");
    requireStripe("synthetic_offline_explicit_factory_input");
    expect(secretValue).not.toHaveBeenCalled();
    expect(webhookValue).not.toHaveBeenCalled();
  });
});
