// Verify the intentionally broader personal retry policy without provider requests.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage } from "../packages/ai/src/providers/faux.ts";
import { retryProviderRequest } from "../packages/ai/src/utils/provider-retry.ts";
import { isRetryableAssistantError, retryAssistantCall } from "../packages/ai/src/utils/retry.ts";

function providerError(status: number, headers: Record<string, string> = {}): Error {
	return Object.assign(new Error(`HTTP ${status}`), {
		status,
		headers: new Headers({ "retry-after-ms": "0", ...headers }),
	});
}

afterEach(() => vi.useRealTimers());

describe("personal assistant retry policy", () => {
	it.each(["insufficient_quota", "billing error", "HTTP 401", "HTTP 400", "unknown provider failure"])(
		"retries any nonempty provider error: %s",
		(errorMessage) => {
			expect(isRetryableAssistantError(fauxAssistantMessage("", { stopReason: "error", errorMessage }))).toBe(true);
		},
	);

	it.each([undefined, ""])("does not classify missing or empty errors: %s", (errorMessage) => {
		expect(isRetryableAssistantError(fauxAssistantMessage("", { stopReason: "error", errorMessage }))).toBe(false);
	});

	it("retries a quota error and returns the original successful response", async () => {
		const failed = fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: "insufficient_quota",
		});
		const success = fauxAssistantMessage("ok");
		const produce = vi.fn().mockResolvedValueOnce(failed).mockResolvedValue(success);
		const result = await retryAssistantCall(produce, { enabled: true, maxRetries: 1, baseDelayMs: 0 }, undefined);
		expect(result).toBe(success);
		expect(produce).toHaveBeenCalledTimes(2);
	});

	it("preserves the retry budget", async () => {
		const failed = fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: "billing error",
		});
		const produce = vi.fn().mockResolvedValue(failed);
		const onRetryFinished = vi.fn();
		const result = await retryAssistantCall(produce, { enabled: true, maxRetries: 2, baseDelayMs: 0 }, undefined, {
			onRetryFinished,
		});
		expect(result).toBe(failed);
		expect(produce).toHaveBeenCalledTimes(3);
		expect(onRetryFinished).toHaveBeenCalledWith(false, 2, "billing error");
	});

	it("leaves disabled retries and empty errors alone", async () => {
		const failed = fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: "",
		});
		const produce = vi.fn().mockResolvedValue(failed);
		await expect(
			retryAssistantCall(produce, { enabled: true, maxRetries: 2, baseDelayMs: 0 }, undefined),
		).resolves.toBe(failed);
		expect(produce).toHaveBeenCalledTimes(1);
		const quota = fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: "insufficient_quota",
		});
		const disabled = vi.fn().mockResolvedValue(quota);
		await expect(
			retryAssistantCall(disabled, { enabled: false, maxRetries: 2, baseDelayMs: 0 }, undefined),
		).resolves.toBe(quota);
		expect(disabled).toHaveBeenCalledTimes(1);
	});

	it("never retries aborted responses", async () => {
		const aborted = fauxAssistantMessage("", {
			stopReason: "aborted",
			errorMessage: "Aborted",
		});
		const produce = vi.fn().mockResolvedValue(aborted);
		await expect(
			retryAssistantCall(produce, { enabled: true, maxRetries: 2, baseDelayMs: 0 }, undefined),
		).resolves.toBe(aborted);
		expect(produce).toHaveBeenCalledTimes(1);
	});

	it("cancels a scheduled backoff without making another request", async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const failed = fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: "HTTP 401",
		});
		const produce = vi.fn().mockResolvedValue(failed);
		const result = retryAssistantCall(
			produce,
			{ enabled: true, maxRetries: 2, baseDelayMs: 1000 },
			controller.signal,
		);
		const check = expect(result).resolves.toMatchObject({
			stopReason: "aborted",
		});
		await vi.advanceTimersByTimeAsync(0);
		controller.abort();
		await check;
		expect(produce).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("personal HTTP retry policy", () => {
	it.each([400, 401, 403, 408, 409, 429, 500, 503, 599])("retries HTTP %s", async (status) => {
		const request = vi.fn().mockRejectedValueOnce(providerError(status)).mockResolvedValue("ok");
		await expect(retryProviderRequest(request, { maxRetries: 1 })).resolves.toBe("ok");
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("honors the provider's explicit no-retry header", async () => {
		const error = providerError(401, { "x-should-retry": "false" });
		const request = vi.fn().mockRejectedValue(error);
		await expect(retryProviderRequest(request, { maxRetries: 2 })).rejects.toBe(error);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("honors explicit status exclusions", async () => {
		const error = providerError(400);
		const request = vi.fn().mockRejectedValue(error);
		await expect(retryProviderRequest(request, { maxRetries: 2, noRetryStatuses: [400] })).rejects.toBe(error);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("reports every failed attempt and stops at the budget", async () => {
		const error = providerError(400);
		const request = vi.fn().mockRejectedValue(error);
		const onErrorResponse = vi.fn();
		await expect(retryProviderRequest(request, { maxRetries: 2, onErrorResponse })).rejects.toBe(error);
		expect(request).toHaveBeenCalledTimes(3);
		expect(onErrorResponse).toHaveBeenCalledTimes(3);
	});

	it("preserves the server delay cap", async () => {
		const request = vi.fn().mockRejectedValue(providerError(401, { "retry-after-ms": "2000" }));
		await expect(retryProviderRequest(request, { maxRetries: 1, maxRetryDelayMs: 1000 })).rejects.toThrow(
			"Server requested 2s retry delay (max: 1s)",
		);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("cancels provider backoff and clears its timer", async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const request = vi.fn().mockRejectedValue(providerError(401, { "retry-after-ms": "1000" }));
		const result = retryProviderRequest(request, {
			maxRetries: 2,
			signal: controller.signal,
		});
		const check = expect(result).rejects.toMatchObject({ name: "AbortError" });
		await vi.advanceTimersByTimeAsync(0);
		controller.abort();
		await check;
		expect(request).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});
});
