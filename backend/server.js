
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { setDefaultResultOrder } from "node:dns";
import { fileURLToPath } from "node:url";

dotenv.config({ path: fileURLToPath(new URL("./.env", import.meta.url)) });
setDefaultResultOrder("ipv4first");

const app = express();
const PORT = process.env.PORT || 5000;
const GEMINI_MODEL = "gemini-3.5-flash-lite";
const GEMINI_FALLBACK_MODEL = "gemini-3.8-flash";
const GEMINI_TIMEOUT_MS = 15000;
const GEMINI_MAX_ATTEMPTS = 3;
const GEMINI_RETRY_BASE_DELAY_MS = 500;
const GEMINI_RETRY_MAX_DELAY_MS = 5000;
const MAX_MESSAGE_LENGTH = 2000;
const allowedOrigins = new Set([
    "https://bhatiakavisha.github.io",
    "http://localhost:5500",
    "http://127.0.0.1:5500"
]);

app.use(cors({
    origin(origin, callback) {
        callback(null, !origin || allowedOrigins.has(origin) || origin.endsWith(".vercel.app"));
    }
}));

app.use(express.json({ limit: "10kb" }));

app.get("/", (req, res) => {
    res.send("Ghumakkad Backend is running!");
});

app.get("/api/health", (req, res) => {
    res.json({
        status: "ok",
        geminiApiKeyConfigured: Boolean(process.env.GEMINI_API_KEY?.trim())
    });
});

function getGeminiError(status, data) {
    const rawCode = data?.error?.status;
    const upstreamCode = typeof rawCode === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(rawCode)
        ? rawCode
        : undefined;

    if (status === 401 || status === 403) {
        return {
            code: "GEMINI_AUTH_ERROR",
            message: `Gemini rejected the credentials or API access (HTTP ${status}).`
        };
    }

    if (status === 404) {
        return {
            code: "GEMINI_MODEL_NOT_FOUND",
            message: "Gemini could not find the configured model or endpoint (HTTP 404)."
        };
    }

    if (status === 429) {
        return {
            code: "GEMINI_QUOTA_EXCEEDED",
            message: "Gemini quota or rate limit exceeded (HTTP 429)."
        };
    }

    if (status === 400) {
        return {
            code: "GEMINI_BAD_REQUEST",
            message: "Gemini rejected the request (HTTP 400). Verify the request format and model compatibility."
        };
    }

    return {
        code: "GEMINI_API_ERROR",
        message: `Gemini API returned HTTP ${status}${upstreamCode ? ` (${upstreamCode})` : ""}.`,
        upstreamCode
    };
}

function getSafeErrorDetails(error, apiKey, message) {
    let errorMessage = typeof error?.message === "string" ? error.message : "Unknown error";
    for (const sensitiveValue of [apiKey, message]) {
        if (sensitiveValue) {
            errorMessage = errorMessage.split(sensitiveValue).join("[REDACTED]");
        }
    }

    const rawCode = error?.cause?.code ?? error?.code;
    const errorCode = typeof rawCode === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(rawCode)
        ? rawCode
        : undefined;

    return {
        message: errorMessage.slice(0, 300),
        code: errorCode
    };
}

function getSafeUpstreamMessage(data, apiKey, message) {
    let errorMessage = typeof data?.error?.message === "string"
        ? data.error.message
        : "";
    for (const sensitiveValue of [apiKey, message]) {
        if (sensitiveValue) {
            errorMessage = errorMessage.split(sensitiveValue).join("[REDACTED]");
        }
    }
    return errorMessage.slice(0, 300);
}

function isRetryableResponse(response, data) {
    if (response.status === 500 || response.status === 503) {
        return true;
    }

    if (response.status !== 429) {
        return false;
    }

    if (response.headers.has("retry-after")) {
        return true;
    }

    const details = data?.error?.details;
    return data?.error?.status === "RESOURCE_EXHAUSTED"
        && Array.isArray(details)
        && details.some(detail => {
            if (!detail?.["@type"]?.endsWith("QuotaFailure") || !Array.isArray(detail.violations)) {
                return false;
            }

            return detail.violations.some(violation =>
                /per.?minute|rate.?limit/i.test(
                    `${violation?.quotaId ?? ""} ${violation?.subject ?? ""} ${violation?.description ?? ""}`
                )
            );
        });
}

function getRetryDelayMs(response, attempt) {
    const retryAfter = response?.headers?.get("retry-after");
    if (retryAfter !== null) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds) && seconds >= 0) {
            return seconds * 1000;
        }

        const retryAt = Date.parse(retryAfter);
        if (Number.isFinite(retryAt)) {
            return Math.max(0, retryAt - Date.now());
        }
    }

    const exponentialLimit = Math.min(
        GEMINI_RETRY_MAX_DELAY_MS,
        GEMINI_RETRY_BASE_DELAY_MS * (2 ** (attempt - 1))
    );
    return Math.random() * exponentialLimit;
}

async function requestGemini(apiKey, message, model) {
    for (let attempt = 1; attempt <= GEMINI_MAX_ATTEMPTS; attempt += 1) {
        const attemptStartedAt = Date.now();
        console.info(`Gemini ${model} API attempt ${attempt}/${GEMINI_MAX_ATTEMPTS} started.`);

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
        let response;
        let data;
        let failure;
        let failureDetails;

        try {
            response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": apiKey
                },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: message }] }]
                }),
                signal: controller.signal
            });
            try {
                data = await response.json();
            } catch (error) {
                if (controller.signal.aborted) {
                    throw error;
                }
                data = null;
            }
        } catch (error) {
            failure = controller.signal.aborted ? "timeout" : "network";
            failureDetails = getSafeErrorDetails(error, apiKey, message);
        } finally {
            clearTimeout(timeout);
        }

        const elapsedMs = Date.now() - attemptStartedAt;
        const httpStatus = response?.status ?? "unavailable";

        if (failure) {
            console.error(
                `Gemini ${model} API attempt ${attempt}/${GEMINI_MAX_ATTEMPTS} failed: ${failure}, ${elapsedMs} ms, HTTP ${httpStatus}` +
                `${failureDetails.code ? `, error code ${failureDetails.code}` : ""}: ${failureDetails.message}`
            );
            if (attempt < GEMINI_MAX_ATTEMPTS) {
                const retryDelayMs = getRetryDelayMs(response, attempt);
                console.info(`Retrying Gemini API attempt ${attempt + 1} after ${Math.round(retryDelayMs)} ms.`);
                await new Promise(resolve => setTimeout(resolve, retryDelayMs));
                continue;
            }
            return { failure, response, elapsedMs };
        }

        console.info(`Gemini ${model} API attempt ${attempt}/${GEMINI_MAX_ATTEMPTS} completed: HTTP ${httpStatus}, ${elapsedMs} ms.`);

        if (attempt < GEMINI_MAX_ATTEMPTS && isRetryableResponse(response, data)) {
            const retryDelayMs = getRetryDelayMs(response, attempt);
            console.info(`Retrying Gemini API attempt ${attempt + 1} after ${Math.round(retryDelayMs)} ms.`);
            await new Promise(resolve => setTimeout(resolve, retryDelayMs));
            continue;
        }

        return { response, data, elapsedMs };
    }
}

app.post("/api/chat", async (req, res) => {
    const message = req.body?.message;

    if (typeof message !== "string" || !message.trim()) {
        return res.status(400).json({ error: "Please enter a valid message." });
    }

    if (message.length > MAX_MESSAGE_LENGTH) {
        return res.status(400).json({
            error: `Messages must be ${MAX_MESSAGE_LENGTH} characters or fewer.`
        });
    }

    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
        return res.status(503).json({
            error: "GEMINI_API_KEY is not configured in backend/.env.",
            code: "MISSING_GEMINI_API_KEY"
        });
    }

    const requestStartedAt = Date.now();
    console.info(`Gemini API request started at ${new Date(requestStartedAt).toISOString()}.`);
    let result = await requestGemini(apiKey, message.trim(), GEMINI_MODEL);
    const shouldFallback = result.failure === "timeout"
        || (result.response?.status === 503 && result.data?.error?.status === "UNAVAILABLE");
    if (shouldFallback) {
        const fallbackReason = result.failure === "timeout"
            ? "timed out after exhausting retries"
            : "returned HTTP 503 (UNAVAILABLE) after exhausting retries";
        console.warn(
            `Gemini primary model ${GEMINI_MODEL} ${fallbackReason}; trying ${GEMINI_FALLBACK_MODEL}.`
        );
        result = await requestGemini(apiKey, message.trim(), GEMINI_FALLBACK_MODEL);
    }

    if (result.failure === "timeout") {
        console.error(`Gemini API request timed out after ${result.elapsedMs} ms.`);
        return res.status(504).json({
            error: "Gemini API request timed out.",
            code: "GEMINI_TIMEOUT"
        });
    }

    if (result.failure === "network") {
        console.error(`Gemini API network request failed (HTTP ${result.response?.status ?? "unavailable"}).`);
        return res.status(502).json({
            error: "Could not connect to the Gemini API.",
            code: "GEMINI_NETWORK_ERROR"
        });
    }

    const { response, data } = result;

    if (!response.ok) {
        const diagnostic = getGeminiError(response.status, data);
        const rawUpstreamCode = data?.error?.status;
        const upstreamCode = diagnostic.upstreamCode
            || (typeof rawUpstreamCode === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(rawUpstreamCode)
                ? rawUpstreamCode
                : undefined);
        const upstreamMessage = getSafeUpstreamMessage(data, apiKey, message);
        console.error(
            `Gemini API error: ${diagnostic.code}, HTTP ${response.status}` +
            `${upstreamCode ? ` (${upstreamCode})` : ""}` +
            `${upstreamMessage ? `: ${upstreamMessage}` : ""}.`
        );
        return res.status(502).json({
            error: diagnostic.message,
            code: diagnostic.code,
            upstreamStatus: response.status,
            ...(diagnostic.upstreamCode ? { upstreamCode: diagnostic.upstreamCode } : {})
        });
    }

    if (!data || typeof data !== "object") {
        console.error("Gemini API returned an invalid JSON response.");
        return res.status(502).json({
            error: "Gemini API returned an invalid response.",
            code: "GEMINI_INVALID_RESPONSE"
        });
    }

    const reply = data.candidates?.[0]?.content?.parts
        ?.map(part => typeof part?.text === "string" ? part.text : "")
        .join("")
        .trim();

    if (!reply) {
        return res.status(502).json({
            error: "Gemini did not return a message.",
            code: "GEMINI_EMPTY_RESPONSE"
        });
    }

    return res.json({ reply });
});

app.use((error, req, res, next) => {
    if (res.headersSent) {
        return next(error);
    }

    if (error?.type === "entity.too.large") {
        return res.status(413).json({ error: "Request body is too large." });
    }

    if (error?.type === "entity.parse.failed") {
        return res.status(400).json({ error: "Request body must contain valid JSON." });
    }

    console.error("Unhandled request error.");
    return res.status(500).json({ error: "Internal server error." });
});

app.listen(PORT, () => {
    console.log(`Ghumakkad backend running on port ${PORT}`);
});
